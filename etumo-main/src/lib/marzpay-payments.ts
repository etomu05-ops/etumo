import { FieldValue } from "firebase-admin/firestore";
import { grantPurchasedCredits } from "@/lib/credits";
import { getAdminDb } from "@/lib/firebase-admin";
import { MarzPayError, marzPayRequest } from "@/lib/marzpay";
import { getPaymentProduct } from "@/lib/payment-products";

interface ProviderTransaction {
  uuid: string;
  reference: string;
  status: string;
  amount?: { raw?: number; currency?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getProviderTransaction(payload: Record<string, unknown>): ProviderTransaction | null {
  const envelope = isRecord(payload.data) ? payload.data : payload;
  const transaction = isRecord(envelope.transaction)
    ? envelope.transaction
    : isRecord(payload.transaction)
      ? payload.transaction
      : null;
  if (
    !transaction ||
    typeof transaction.uuid !== "string" ||
    typeof transaction.reference !== "string" ||
    typeof transaction.status !== "string"
  ) {
    return null;
  }
  return {
    uuid: transaction.uuid,
    reference: transaction.reference,
    status: transaction.status,
    ...(isRecord(transaction.amount) && {
      amount: {
        raw: typeof transaction.amount.raw === "number" ? transaction.amount.raw : undefined,
        currency: typeof transaction.amount.currency === "string" ? transaction.amount.currency : undefined,
      },
    }),
  };
}

function normalizePaymentStatus(status: string): "successful" | "failed" | "cancelled" | "pending" {
  switch (status.toLowerCase()) {
    case "completed":
    case "successful":
    case "success":
      return "successful";
    case "failed":
    case "failure":
      return "failed";
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return "pending";
  }
}

export async function reconcileMarzPayPayment(input: {
  reference: string;
  userId?: string;
  providerTransactionId?: string;
  webhookPayload?: string;
}): Promise<"pending" | "successful" | "failed" | "cancelled"> {
  const db = getAdminDb();
  const paymentRef = db.collection("payments").doc(input.reference);
  const paymentSnapshot = await paymentRef.get();
  if (!paymentSnapshot.exists) throw new MarzPayError("Payment reference was not found.");

  const payment = paymentSnapshot.data()!;
  if (payment.provider !== "marzpay" || (input.userId && payment.userId !== input.userId)) {
    throw new MarzPayError("Payment reference was not found.");
  }
  if (payment.status === "successful") {
    if (input.webhookPayload) {
      await paymentRef.set({
        lastWebhookPayload: input.webhookPayload,
        lastWebhookReceivedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return "successful";
  }
  const providerTransactionId = payment.providerTransactionId || input.providerTransactionId;
  if (typeof providerTransactionId !== "string" || !/^[0-9a-f-]{36}$/i.test(providerTransactionId)) {
    return "pending";
  }
  if (payment.providerTransactionId && input.providerTransactionId &&
    payment.providerTransactionId !== input.providerTransactionId) {
    throw new MarzPayError("MarzPay transaction did not match the payment.");
  }

  const product = getPaymentProduct(payment.productId);
  if (!product || payment.amountUgx !== product.amountUgx || payment.credits !== product.credits) {
    throw new MarzPayError("Stored payment details do not match the product catalog.");
  }

  const providerResult = await marzPayRequest(
    `transactions/${encodeURIComponent(providerTransactionId)}`,
    { method: "GET" }
  );
  const transaction = getProviderTransaction(providerResult.body);
  if (
    !transaction ||
    transaction.uuid !== providerTransactionId ||
    transaction.reference !== input.reference ||
    transaction.amount?.raw !== payment.amountUgx ||
    transaction.amount.currency !== "UGX"
  ) {
    throw new MarzPayError("MarzPay transaction details did not match the pending payment.");
  }

  const status = normalizePaymentStatus(transaction.status);
  const timestamp = FieldValue.serverTimestamp();
  if (status === "successful" && product.kind === "credits") {
    await grantPurchasedCredits({
      userId: payment.userId,
      amount: product.credits,
      idempotencyKey: `marzpay-purchase:${input.reference}`,
      paymentReference: input.reference,
      marzPayConfirmation: {
        providerTransactionId: transaction.uuid,
        providerStatus: transaction.status,
        webhookPayload: input.webhookPayload,
      },
    });
    return status;
  }

  const update: Record<string, unknown> = {
    status,
    providerStatus: transaction.status,
    providerTransactionId: transaction.uuid,
    updatedAt: timestamp,
  };
  if (input.webhookPayload) {
    update.lastWebhookPayload = input.webhookPayload;
    update.lastWebhookReceivedAt = timestamp;
  }
  await paymentRef.set(update, { merge: true });
  return status;
}
