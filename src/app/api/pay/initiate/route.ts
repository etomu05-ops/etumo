import { randomUUID } from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getAdminDb } from "@/lib/firebase-admin";
import { getMarzPayCallbackUrl, marzPayRequest } from "@/lib/marzpay";
import { getPaymentProduct } from "@/lib/payment-products";
import { normalizeUgandanPhoneNumber } from "@/lib/phone-verification";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const body: unknown = await req.json();
    if (!isRecord(body) || typeof body.productId !== "string" || typeof body.phoneNumber !== "string") {
      return NextResponse.json({ error: "Choose a product and enter a valid phone number." }, { status: 400 });
    }
    const product = getPaymentProduct(body.productId);
    if (!product) {
      return NextResponse.json({ error: "The selected payment product is not available." }, { status: 400 });
    }
    const phoneNumber = normalizeUgandanPhoneNumber(body.phoneNumber);
    if (!phoneNumber) {
      return NextResponse.json({ error: "Enter a valid Ugandan mobile number." }, { status: 400 });
    }

    const callbackUrl = getMarzPayCallbackUrl();
    const reference = randomUUID();
    const paymentRef = getAdminDb().collection("payments").doc(reference);
    await paymentRef.create({
      userId,
      reference,
      productId: body.productId,
      ...(product.kind === "credits" && { packageId: product.packageId }),
      amountUgx: product.amountUgx,
      credits: product.credits,
      phoneNumber,
      status: "pending",
      provider: "marzpay",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    const requestBody: Record<string, unknown> = {
      amount: product.amountUgx,
      phone_number: phoneNumber,
      reference,
      country: "UG",
      description: `E tomu ${product.name}`,
      metadata: [{ productId: body.productId }],
    };
    if (callbackUrl) requestBody.callback_url = callbackUrl;

    const providerResult = await marzPayRequest("collect-money", {
      method: "POST",
      body: requestBody,
    });
    const responseData = isRecord(providerResult.body.data) ? providerResult.body.data : null;
    const transaction = responseData && isRecord(responseData.transaction)
      ? responseData.transaction
      : null;
    if (
      providerResult.body.status !== "success" ||
      typeof transaction?.uuid !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(transaction.uuid) ||
      transaction.reference !== reference
    ) {
      await paymentRef.update({
        status: "failed",
        initiationError: "MarzPay returned an invalid collection response.",
        updatedAt: FieldValue.serverTimestamp(),
      });
      return NextResponse.json({ error: "Etomu Pay could not confirm the payment request." }, { status: 502 });
    }

    await paymentRef.update({
      providerTransactionId: transaction.uuid,
      providerStatus: typeof transaction.status === "string" ? transaction.status : "pending",
      updatedAt: FieldValue.serverTimestamp(),
    });

    return NextResponse.json({ success: true, reference, status: "Pending" }, { status: 200 });
  } catch (error) {
    console.error("MarzPay payment initiation failed:", error);
    return NextResponse.json({ error: "Unable to initiate the payment right now." }, { status: 502 });
  }
}
