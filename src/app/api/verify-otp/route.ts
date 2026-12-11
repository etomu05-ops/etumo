import { timingSafeEqual } from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { grantTrialCredits } from "@/lib/credits";
import { getPhoneClaimDocumentId, hashOtp } from "@/lib/phone-verification";

function matchesOtp(userId: string, code: string, storedHash: unknown): boolean {
  if (typeof storedHash !== "string" || !/^[a-f0-9]{64}$/i.test(storedHash)) {
    return false;
  }
  const expected = Buffer.from(hashOtp(userId, code), "hex");
  const actual = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const body = await req.json();
    if (!body || typeof body !== "object" || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
      return NextResponse.json({ error: "Enter the six-digit verification code." }, { status: 400 });
    }

    const db = getAdminDb();
    const userRef = db.collection("users").doc(userId);
    const verificationResult = await db.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) {
        return { error: "Request a new verification code.", status: 404 as const };
      }

      const userData = userSnapshot.data()!;
      const otpData = userData.otpData;
      const phoneNumber = userData.phoneVerified === true
        ? userData.verifiedPhoneNumber
        : otpData?.targetPhone;
      if (typeof phoneNumber !== "string" || !/^\+256[37]\d{8}$/.test(phoneNumber)) {
        return { error: "Request a new verification code.", status: 400 as const };
      }

      if (userData.phoneVerified !== true) {
        if (!otpData || typeof otpData.codeHash !== "string") {
          return { error: "Request a new verification code.", status: 400 as const };
        }
        if (!Number.isSafeInteger(otpData.expiresAt) || Date.now() > otpData.expiresAt) {
          return { error: "Verification code has expired. Request a new one.", status: 400 as const };
        }
        if (typeof otpData.attempts === "number" && otpData.attempts >= 5) {
          return { error: "Too many attempts. Request a new verification code.", status: 429 as const };
        }
        if (!matchesOtp(userId, body.code, otpData.codeHash)) {
          transaction.update(userRef, { "otpData.attempts": (otpData.attempts || 0) + 1 });
          return { error: "Invalid verification code.", status: 400 as const };
        }
      }

      const claimRef = db.collection("phone_claims").doc(getPhoneClaimDocumentId(phoneNumber));
      const phoneMatchesQuery = db.collection("users").where("verifiedPhoneNumber", "==", phoneNumber);
      const [claimSnapshot, phoneMatches] = await Promise.all([
        transaction.get(claimRef),
        transaction.get(phoneMatchesQuery),
      ]);
      if (claimSnapshot.exists && claimSnapshot.data()?.userId !== userId) {
        return {
          error: "This phone number has already been verified on another account.",
          status: 403 as const,
        };
      }
      if (phoneMatches.docs.some((document) => document.id !== userId)) {
        return {
          error: "This phone number has already been verified on another account.",
          status: 403 as const,
        };
      }

      if (!claimSnapshot.exists) {
        transaction.set(claimRef, {
          userId,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      if (userData.phoneVerified !== true) {
        transaction.update(userRef, {
          phoneVerified: true,
          verifiedPhoneNumber: phoneNumber,
          freeProjectClaimed: true,
        });
      }
      return { success: true as const };
    });

    if ("error" in verificationResult) {
      return NextResponse.json(
        { error: verificationResult.error },
        { status: verificationResult.status }
      );
    }

    const trialGrant = await grantTrialCredits(userId, `trial-grant:${userId}`);
    await userRef.update({ otpData: null });
    return NextResponse.json(
      { success: true, trialCreditsGranted: trialGrant.alreadyGranted ? 0 : trialGrant.granted },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error verifying phone number:", error);
    return NextResponse.json({ error: "Unable to verify this phone number right now." }, { status: 500 });
  }
}
