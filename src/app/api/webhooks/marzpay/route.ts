import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { MarzPayError } from "@/lib/marzpay";
import { reconcileMarzPayPayment } from "@/lib/marzpay-payments";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(req: Request) {
  const rawPayload = await req.text();
  if (rawPayload.length > 32_000) {
    return NextResponse.json({ error: "Webhook payload is too large." }, { status: 413 });
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(rawPayload);
  } catch {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }
  if (!isRecord(parsedPayload)) {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }

  const event = isRecord(parsedPayload.data) ? parsedPayload.data : parsedPayload;
  const eventType = typeof event.event_type === "string"
    ? event.event_type
    : parsedPayload.event_type;
  const transaction = isRecord(event.transaction)
    ? event.transaction
    : isRecord(parsedPayload.transaction)
      ? parsedPayload.transaction
      : null;
  if (
    typeof eventType !== "string" ||
    !["collection.completed", "collection.failed", "collection.cancelled"].includes(eventType) ||
    !transaction ||
    typeof transaction.reference !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(transaction.reference) ||
    typeof transaction.uuid !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(transaction.uuid)
  ) {
    return NextResponse.json({ error: "Unsupported MarzPay webhook event." }, { status: 400 });
  }

  try {
    const payment = await getAdminDb().collection("payments").doc(transaction.reference).get();
    const storedTransactionId = payment.data()?.providerTransactionId;
    if (!payment.exists || (storedTransactionId && storedTransactionId !== transaction.uuid)) {
      return NextResponse.json({ error: "Payment reference was not found." }, { status: 404 });
    }
    await reconcileMarzPayPayment({
      reference: transaction.reference,
      providerTransactionId: transaction.uuid,
      webhookPayload: rawPayload,
    });
    return NextResponse.json({ received: true }, { status: 200 });
  } catch (error) {
    if (error instanceof MarzPayError && error.message === "Payment reference was not found.") {
      return NextResponse.json({ error: "Payment reference was not found." }, { status: 404 });
    }
    console.error("MarzPay webhook reconciliation failed:", error);
    return NextResponse.json({ error: "Unable to reconcile the MarzPay event." }, { status: 502 });
  }
}
