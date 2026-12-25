import { createHash, randomUUID } from "crypto";
import { Timestamp } from "firebase-admin/firestore";
import { getGeminiUsageLog, type AiUsageLogData } from "@/lib/ai-usage";
import { getAdminDb } from "@/lib/firebase-admin";
import { CREDIT_PACKAGES } from "@/lib/pricing";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";

const AI_RATE_WINDOW_MS = 60 * 60 * 1000;
const AI_REQUESTS_PER_HOUR = 20;

export function getAiCreditError(error: unknown): {
  code: string;
  message: string;
  status: number;
  details?: { requiredCredits?: number; availableCredits?: number };
  packages?: typeof CREDIT_PACKAGES;
} | null {
  if (!(error instanceof CreditLedgerError)) return null;
  return {
    code: error.code,
    message: error.message,
    status: error.code === "INSUFFICIENT_CREDITS" ? 402
      : error.code === "TERMS_REQUIRED" ? 403
        : error.code === "RATE_LIMITED" ? 429
        : error.code === "IDEMPOTENCY_CONFLICT" || error.code === "RESERVATION_CLOSED" ? 409
          : 400,
    ...(error.details && { details: error.details }),
    ...(error.code === "INSUFFICIENT_CREDITS" && { packages: CREDIT_PACKAGES }),
  };
}

export async function reserveGeminiOperation(
  userId: string,
  operation: string,
  options?: { minCredits?: number; purchasedOnly?: boolean }
): Promise<string> {
  const minCredits = Math.max(1, options?.minCredits ?? 1);
  const purchasedOnly = options?.purchasedOnly === true;
  const balances = await getCreditBalance(userId);
  const available = purchasedOnly ? balances.purchasedCredits : balances.creditBalance;
  if (available < minCredits) {
    throw new CreditLedgerError(
      "INSUFFICIENT_CREDITS",
      purchasedOnly
        ? `This feature requires at least ${minCredits} purchased credits. Top up with Etomu Pay to continue.`
        : `You need at least ${minCredits} credits to run this AI operation.`,
      {
        requiredCredits: minCredits,
        availableCredits: available,
      }
    );
  }

  const now = Date.now();
  const window = Math.floor(now / AI_RATE_WINDOW_MS);
  const rateLimitId = createHash("sha256").update(userId).digest("hex");
  const rateLimitRef = getAdminDb().collection("ai_rate_limits").doc(rateLimitId);
  await getAdminDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(rateLimitRef);
    const data = snapshot.data();
    const count = data?.window === window && Number.isSafeInteger(data.count) ? data.count : 0;
    if (count >= AI_REQUESTS_PER_HOUR) {
      throw new CreditLedgerError("RATE_LIMITED", "Too many AI requests. Please try again later.");
    }
    transaction.set(rateLimitRef, {
      window,
      count: count + 1,
      expiresAt: Timestamp.fromMillis((window + 2) * AI_RATE_WINDOW_MS),
    });
  });

  const reservation = await reserveCredits({
    userId,
    amount: minCredits,
    operation,
    idempotencyKey: `${operation}:${randomUUID()}`,
    purchasedOnly,
  });
  if (!reservation.isNew) {
    throw new CreditLedgerError("RESERVATION_CLOSED", "This AI operation could not reserve credits.");
  }
  return reservation.reservationId;
}

export async function releaseGeminiOperation(userId: string, reservationId: string): Promise<void> {
  await releaseCredits(userId, reservationId);
}

export async function billGeminiOperation(input: {
  userId: string;
  operation: string;
  reservationId?: string;
  usage?: AiUsageLogData;
  model?: string;
  usageMetadata?: unknown;
  minCredits?: number;
}): Promise<{ creditsCharged: number }> {
  const rawUsage = input.usage || (input.model && input.usageMetadata !== undefined
    ? getGeminiUsageLog(input.model, input.usageMetadata)
    : null);
  if (!rawUsage) throw new Error("Gemini usage metadata is required for billing.");
  if (!rawUsage.creditsCharged) {
    throw new Error("Gemini usage did not produce a valid credit charge.");
  }
  const creditsCharged = Math.max(rawUsage.creditsCharged, input.minCredits ?? 1);
  const usage: AiUsageLogData = { ...rawUsage, creditsCharged };
  const reservationId = input.reservationId || (await reserveCredits({
    userId: input.userId,
    amount: creditsCharged,
    operation: input.operation,
    idempotencyKey: randomUUID(),
  })).reservationId;

  try {
    await settleCredits(input.userId, reservationId, undefined, undefined, usage);
  } catch (error) {
    try {
      await releaseCredits(input.userId, reservationId);
    } catch (releaseError) {
      console.error("Failed to release AI credits after settlement error:", releaseError);
    }
    throw error;
  }

  return { creditsCharged };
}
