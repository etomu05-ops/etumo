import { randomInt } from "crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getPhoneClaimDocumentId, getRateLimitDocumentId, hashOtp, normalizeUgandanPhoneNumber } from "@/lib/phone-verification";
import { MarzSmsConfigurationError, MarzSmsError, sendMarzSms } from "@/lib/marz-sms";

const RATE_WINDOW_MS = 60 * 60 * 1000;

function getClientIp(req: Request): string | null {
  const forwardedFor = req.headers.get("x-forwarded-for");
  const ip = req.headers.get("x-real-ip")?.trim() ||
    forwardedFor?.split(",").pop()?.trim();
  return ip && ip.length <= 128 ? ip : null;
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const body = await req.json();
    if (!body || typeof body !== "object" || typeof body.phoneNumber !== "string") {
      return NextResponse.json({ error: "A valid phone number is required." }, { status: 400 });
    }
    const phoneNumber = normalizeUgandanPhoneNumber(body.phoneNumber);
    if (!phoneNumber) {
      return NextResponse.json({ error: "Enter a valid Ugandan mobile number." }, { status: 400 });
    }

    const db = getAdminDb();
    const userRef = db.collection("users").doc(userId);
    const claimRef = db.collection("phone_claims").doc(getPhoneClaimDocumentId(phoneNumber));
    const [userSnapshot, claimSnapshot, existingPhoneUsers] = await Promise.all([
      userRef.get(),
      claimRef.get(),
      db.collection("users").where("verifiedPhoneNumber", "==", phoneNumber).get(),
    ]);
    if (userSnapshot.data()?.phoneVerified === true) {
      return NextResponse.json({ error: "This account already has a verified phone number." }, { status: 409 });
    }
    if (
      (claimSnapshot.exists && claimSnapshot.data()?.userId !== userId) ||
      existingPhoneUsers.docs.some((document) => document.id !== userId)
    ) {
      return NextResponse.json(
        { error: "This phone number has already been verified on another account." },
        { status: 403 }
      );
    }

    const otp = randomInt(100_000, 1_000_000).toString();
    const sentAt = Date.now();
    const ipAddress = getClientIp(req);
    const rateLimitEntries = [
      { key: `account:${userId}`, limit: 5 },
      { key: `phone:${phoneNumber}`, limit: 5 },
      ...(ipAddress ? [{ key: `ip:${ipAddress}`, limit: 10 }] : []),
    ].map(({ key, limit }) => ({
      ref: db.collection("otp_rate_limits").doc(getRateLimitDocumentId("send", key)),
      limit,
    }));

    const requestResult = await db.runTransaction(async (transaction) => {
      const currentUser = await transaction.get(userRef);
      const rateLimitSnapshots = await Promise.all(
        rateLimitEntries.map(({ ref }) => transaction.get(ref))
      );
      const currentData = currentUser.data();
      if (currentData?.phoneVerified === true) {
        return { error: "This account already has a verified phone number.", status: 409 as const };
      }

      const previousSentAt = currentData?.otpData?.sentAt;
      if (typeof previousSentAt === "number" && sentAt - previousSentAt < 60_000) {
        return {
          error: "Wait one minute before requesting another verification code.",
          status: 429 as const,
        };
      }

      const currentWindow = Math.floor(sentAt / RATE_WINDOW_MS);
      if (rateLimitSnapshots.some((snapshot, index) => {
        const data = snapshot.data();
        return data?.window === currentWindow &&
          typeof data.count === "number" &&
          data.count >= rateLimitEntries[index].limit;
      })) {
        return {
          error: "Too many verification messages were requested. Try again later.",
          status: 429 as const,
        };
      }

      const expiresAt = Timestamp.fromMillis(sentAt + RATE_WINDOW_MS * 2);
      rateLimitEntries.forEach(({ ref }, index) => {
        const data = rateLimitSnapshots[index].data();
        const count = data?.window === currentWindow && typeof data.count === "number"
          ? data.count + 1
          : 1;
        transaction.set(ref, { window: currentWindow, count, expiresAt });
      });

      const otpData = {
        codeHash: hashOtp(userId, otp),
        expiresAt: sentAt + 5 * 60 * 1000,
        sentAt,
        attempts: 0,
        targetPhone: phoneNumber,
      };
      transaction.set(userRef, {
        ...(currentUser.exists ? {} : {
          phoneVerified: false,
          trialCredits: 0,
          promoCredits: 0,
          purchasedCredits: 0,
          creditBalance: 0,
          createdAt: FieldValue.serverTimestamp(),
        }),
        otpData,
      }, { merge: true });

      return { success: true as const };
    });

    if ("error" in requestResult) {
      return NextResponse.json(
        { error: requestResult.error },
        { status: requestResult.status }
      );
    }

    try {
      await sendMarzSms(
        phoneNumber,
        `Your Etomu verification code is ${otp}. It expires in 5 minutes.`
      );
    } catch (error) {
      await userRef.update({ otpData: FieldValue.delete() }).catch((cleanupError) => {
        console.error("Failed to clear OTP state after SMS delivery failure:", cleanupError);
      });
      if (error instanceof MarzSmsConfigurationError) {
        console.error("MarzSMS configuration error:", error.message);
        return NextResponse.json({ error: "Phone verification is temporarily unavailable." }, { status: 503 });
      }
      if (error instanceof MarzSmsError) {
        console.error("MarzSMS rejected the OTP request.", {
          statusCode: error.statusCode,
          providerCode: error.providerCode,
          providerMessage: error.providerMessage,
        });
        if (error.statusCode === 401 || error.providerCode === "invalid_credentials") {
          return NextResponse.json({ error: "SMS service credentials were rejected. Please contact support." }, { status: 503 });
        }
        if (error.statusCode === 402 || error.providerCode === "insufficient_balance") {
          return NextResponse.json({ error: "Phone verification SMS is temporarily unavailable. Please contact support." }, { status: 503 });
        }
        if (error.statusCode === 403 || error.providerCode === "international_not_allowed") {
          return NextResponse.json({ error: "The SMS account cannot send to this number. Please contact support." }, { status: 503 });
        }
        if (error.statusCode === 422 ||
          error.providerCode === "invalid_phone_numbers" ||
          error.providerCode === "invalid_recipients") {
          return NextResponse.json({ error: "The SMS provider rejected this phone number. Check the number and try again." }, { status: 400 });
        }
      }
      console.error("MarzSMS transmission failed:", error);
      return NextResponse.json({ error: "The SMS provider could not deliver the code." }, { status: 502 });
    }

    return NextResponse.json({ success: true, sentTo: phoneNumber }, { status: 200 });
  } catch (error) {
    console.error("Error sending verification code:", error);
    return NextResponse.json({ error: "Unable to send a verification code right now." }, { status: 500 });
  }
}
