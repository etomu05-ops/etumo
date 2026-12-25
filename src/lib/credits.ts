import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type DocumentSnapshot,
  type DocumentReference,
  type QueryDocumentSnapshot,
  type Transaction,
} from "firebase-admin/firestore";
import { createHash } from "crypto";
import { getAdminDb } from "@/lib/firebase-admin";
import { getPhoneClaimDocumentId } from "@/lib/phone-verification";
import { CURRENT_TERMS_VERSION } from "@/lib/terms";
import { AiUsageLogData } from "@/lib/ai-usage";

const TRIAL_CREDITS = 150;
const TRIAL_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

type CreditBucket = "trial" | "promo" | "purchased";
type CreditOperationType =
  | "grant"
  | "purchase"
  | "reservation"
  | "deduction"
  | "refund"
  | "release"
  | "expiration";

export interface PromoAllocation {
  bucketId: string;
  credits: number;
  expiresAtMillis?: number;
}

export interface CreditAllocation {
  trialCredits: number;
  purchasedCredits: number;
  promoLots: PromoAllocation[];
}

interface CreditReservation {
  type: "reservation";
  userId: string;
  amount: number;
  operation: string;
  idempotencyKey: string;
  status: "reserved" | "settled" | "released" | "refunded";
  allocations: CreditAllocation;
  settledAmount?: number;
  settledAllocations?: CreditAllocation;
  result?: unknown;
}

export interface CreditReservationResult {
  reservationId: string;
  amount: number;
  allocations: CreditAllocation;
  status: CreditReservation["status"];
  result?: unknown;
  isNew: boolean;
}

interface CreditBalances {
  trialCredits: number;
  promoCredits: number;
  purchasedCredits: number;
  creditBalance: number;
}

interface PromoLot {
  id: string;
  ref: DocumentReference;
  remainingCredits: number;
  expiresAt: unknown;
  expiresAtMillis?: number;
}

interface AccountState {
  balances: CreditBalances;
  trialExpiresAt: unknown;
  trialExpiresAtMillis?: number;
  expiredPromoLots: PromoLot[];
  activePromoLots: PromoLot[];
  expiredTrialCredits: number;
}

export class CreditLedgerError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: { requiredCredits?: number; availableCredits?: number }
  ) {
    super(message);
    this.name = "CreditLedgerError";
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new CreditLedgerError("INVALID_AMOUNT", `${name} must be a positive whole number.`);
  }
}

function assertUserId(userId: string): void {
  if (typeof userId !== "string" || !userId.trim() || userId.includes("/")) {
    throw new CreditLedgerError("INVALID_USER_ID", "A valid user ID is required.");
  }
}

function assertIdempotencyKey(value: string): void {
  if (typeof value !== "string" || value.trim().length < 8 || value.length > 200) {
    throw new CreditLedgerError("INVALID_IDEMPOTENCY_KEY", "A valid idempotency key is required.");
  }
}

function operationId(userId: string, idempotencyKey: string): string {
  return createHash("sha256").update(`${userId}\0${idempotencyKey}`).digest("hex");
}

function readCredits(value: unknown, field: string): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new CreditLedgerError("INVALID_ACCOUNT", `The ${field} balance is invalid.`);
  }
  return value as number;
}

function toMillis(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "object" && value !== null && "toMillis" in value) {
    const toMillis = (value as { toMillis?: unknown }).toMillis;
    if (typeof toMillis === "function") return toMillis.call(value);
  }
  return undefined;
}

function readExpiration(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const millis = toMillis(value);
  if (millis === undefined || !Number.isFinite(millis)) {
    throw new CreditLedgerError("INVALID_ACCOUNT", `The ${label} expiry is invalid.`);
  }
  return millis;
}

function getAccountBalances(data: DocumentData | undefined): CreditBalances {
  const trialCredits = readCredits(data?.trialCredits, "trial");
  const promoCredits = readCredits(data?.promoCredits, "promo");
  const purchasedCredits = readCredits(data?.purchasedCredits, "purchased");
  return {
    trialCredits,
    promoCredits,
    purchasedCredits,
    creditBalance: trialCredits + promoCredits + purchasedCredits,
  };
}

function assertAccountBalanceConsistent(
  accountData: DocumentData | undefined
): void {
  const balances = getAccountBalances(accountData);
  if (accountData?.creditBalance !== undefined && accountData.creditBalance !== balances.creditBalance) {
    throw new CreditLedgerError("INVALID_ACCOUNT", "The stored credit balance does not match its buckets.");
  }
}

function getRecordRef(id: string) {
  return getAdminDb().collection("credit_transactions").doc(id);
}

function getUserRef(userId: string) {
  return getAdminDb().collection("users").doc(userId);
}

function validateExistingOperation(
  existing: DocumentData,
  expected: { type: string; amount: number; operation?: string; bucket?: CreditBucket }
): void {
  if (
    existing.type !== expected.type ||
    existing.amount !== expected.amount ||
    (expected.operation !== undefined && existing.operation !== expected.operation) ||
    (expected.bucket !== undefined && existing.bucket !== expected.bucket)
  ) {
    throw new CreditLedgerError(
      "IDEMPOTENCY_CONFLICT",
      "This idempotency key was already used for a different operation."
    );
  }
}

function readPromoLot(
  snapshot: QueryDocumentSnapshot
): PromoLot {
  const data = snapshot.data();
  if (data.remainingCredits === undefined) {
    throw new CreditLedgerError("INVALID_ACCOUNT", `The promo lot ${snapshot.id} has no remaining balance.`);
  }
  const remainingCredits = readCredits(data.remainingCredits, `promo lot ${snapshot.id}`);
  const expiresAtMillis = readExpiration(data.expiresAt, `promo lot ${snapshot.id}`);
  return {
    id: snapshot.id,
    ref: snapshot.ref,
    remainingCredits,
    expiresAt: data.expiresAt ?? null,
    expiresAtMillis,
  };
}

async function loadAccountState(
  transaction: Transaction,
  userId: string,
  now: number,
  accountData: DocumentData | undefined
): Promise<AccountState> {
  const balances = getAccountBalances(accountData);
  const trialExpiresAt = accountData?.trialExpiresAt ?? null;
  const trialExpiresAtMillis = readExpiration(trialExpiresAt, "trial");
  const trialExpired =
    balances.trialCredits > 0 &&
    trialExpiresAtMillis !== undefined &&
    trialExpiresAtMillis <= now;
  const expiredTrialCredits = trialExpired ? balances.trialCredits : 0;

  const lotsQuery = getUserRef(userId).collection("credit_buckets").where("status", "==", "active");
  const lotsSnapshot = await transaction.get(lotsQuery);
  const lots = lotsSnapshot.docs.map(readPromoLot);
  const trackedPromoCredits = lots.reduce((total, lot) => total + lot.remainingCredits, 0);

  if (trackedPromoCredits !== balances.promoCredits) {
    throw new CreditLedgerError(
      "INVALID_ACCOUNT",
      "The promotional credit balance does not match its credit buckets."
    );
  }

  const expiredPromoLots = lots.filter(
    (lot) =>
      lot.remainingCredits > 0 &&
      lot.expiresAtMillis !== undefined &&
      lot.expiresAtMillis <= now
  );
  const expiredPromoCredits = expiredPromoLots.reduce(
    (total, lot) => total + lot.remainingCredits,
    0
  );
  const activePromoLots = lots.filter(
    (lot) =>
      lot.remainingCredits > 0 &&
      (lot.expiresAtMillis === undefined || lot.expiresAtMillis > now)
  );
  const trialCredits = balances.trialCredits - expiredTrialCredits;
  const promoCredits = balances.promoCredits - expiredPromoCredits;
  const purchasedCredits = balances.purchasedCredits;

  return {
    balances: {
      trialCredits,
      promoCredits,
      purchasedCredits,
      creditBalance: trialCredits + promoCredits + purchasedCredits,
    },
    trialExpiresAt,
    trialExpiresAtMillis,
    expiredPromoLots,
    activePromoLots,
    expiredTrialCredits,
  };
}

function writeExpirations(
  transaction: Transaction,
  userId: string,
  accountState: AccountState
): void {
  for (const lot of accountState.expiredPromoLots) {
    transaction.update(lot.ref, {
      remainingCredits: 0,
      status: "expired",
      expiredAt: FieldValue.serverTimestamp(),
    });
    transaction.create(getRecordRef(operationId(userId, `expire-promo:${lot.id}`)), {
      userId,
      type: "expiration" satisfies CreditOperationType,
      status: "completed",
      bucket: "promo" satisfies CreditBucket,
      amount: lot.remainingCredits,
      sourceBucketId: lot.id,
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  if (accountState.expiredTrialCredits > 0) {
    transaction.create(getRecordRef(operationId(userId, "expire-trial")), {
      userId,
      type: "expiration" satisfies CreditOperationType,
      status: "completed",
      bucket: "trial" satisfies CreditBucket,
      amount: accountState.expiredTrialCredits,
      createdAt: FieldValue.serverTimestamp(),
    });
  }

}

export function allocateCreditBuckets(input: {
  amount: number;
  trialCredits: number;
  purchasedCredits: number;
  promoLots: Array<{
    bucketId: string;
    remainingCredits: number;
    expiresAtMillis?: number;
  }>;
}): CreditAllocation | null {
  const { amount } = input;
  let remaining = amount;
  const allocation: CreditAllocation = {
    trialCredits: 0,
    purchasedCredits: 0,
    promoLots: [],
  };

  const expiringLots = input.promoLots
    .filter((lot) => lot.expiresAtMillis !== undefined)
    .sort((a, b) => a.expiresAtMillis! - b.expiresAtMillis!);
  const nonExpiringLots = input.promoLots.filter((lot) => lot.expiresAtMillis === undefined);

  const consumeLots = (lots: typeof input.promoLots) => {
    for (const lot of lots) {
      if (remaining === 0) break;
      const credits = Math.min(remaining, lot.remainingCredits);
      allocation.promoLots.push({
        bucketId: lot.bucketId,
        credits,
        ...(lot.expiresAtMillis !== undefined && { expiresAtMillis: lot.expiresAtMillis }),
      });
      remaining -= credits;
    }
  };

  consumeLots(expiringLots);
  if (remaining > 0) {
    allocation.trialCredits = Math.min(remaining, input.trialCredits);
    remaining -= allocation.trialCredits;
  }
  consumeLots(nonExpiringLots);
  if (remaining > 0) {
    allocation.purchasedCredits = Math.min(remaining, input.purchasedCredits);
    remaining -= allocation.purchasedCredits;
  }

  return remaining === 0 ? allocation : null;
}

function getAllocationPromoTotal(allocation: CreditAllocation): number {
  return allocation.promoLots.reduce((total, lot) => total + lot.credits, 0);
}

function getAllocationTotal(allocation: CreditAllocation): number {
  return allocation.trialCredits + allocation.purchasedCredits + getAllocationPromoTotal(allocation);
}

export function splitCreditAllocation(
  allocation: CreditAllocation,
  chargedAmount: number,
): { charged: CreditAllocation; returned: CreditAllocation } {
  if (!Number.isSafeInteger(chargedAmount) || chargedAmount < 0 || chargedAmount > getAllocationTotal(allocation)) {
    throw new CreditLedgerError("INVALID_AMOUNT", "The settled credit amount exceeds its reservation.");
  }
  let remaining = chargedAmount;
  const charged: CreditAllocation = { trialCredits: 0, purchasedCredits: 0, promoLots: [] };
  const expiringLots = allocation.promoLots
    .filter((lot) => lot.expiresAtMillis !== undefined)
    .sort((a, b) => a.expiresAtMillis! - b.expiresAtMillis!);
  const nonExpiringLots = allocation.promoLots.filter((lot) => lot.expiresAtMillis === undefined);

  const takeLots = (lots: PromoAllocation[]) => {
    for (const lot of lots) {
      if (remaining === 0) break;
      const credits = Math.min(remaining, lot.credits);
      if (credits > 0) charged.promoLots.push({ ...lot, credits });
      remaining -= credits;
    }
  };
  takeLots(expiringLots);
  charged.trialCredits = Math.min(remaining, allocation.trialCredits);
  remaining -= charged.trialCredits;
  takeLots(nonExpiringLots);
  charged.purchasedCredits = Math.min(remaining, allocation.purchasedCredits);
  remaining -= charged.purchasedCredits;
  if (remaining !== 0) {
    throw new CreditLedgerError("INVALID_RESERVATION", "The reserved credit buckets do not cover the charge.");
  }

  const chargedPromoCredits = new Map(charged.promoLots.map((lot) => [lot.bucketId, lot.credits]));
  const returned: CreditAllocation = {
    trialCredits: allocation.trialCredits - charged.trialCredits,
    purchasedCredits: allocation.purchasedCredits - charged.purchasedCredits,
    promoLots: allocation.promoLots.flatMap((lot) => {
      const credits = lot.credits - (chargedPromoCredits.get(lot.bucketId) || 0);
      return credits > 0 ? [{ ...lot, credits }] : [];
    }),
  };
  return { charged, returned };
}

function mergeCreditAllocations(first: CreditAllocation, second: CreditAllocation): CreditAllocation {
  const promoLots = new Map<string, PromoAllocation>();
  for (const lot of [...first.promoLots, ...second.promoLots]) {
    const existing = promoLots.get(lot.bucketId);
    promoLots.set(lot.bucketId, {
      bucketId: lot.bucketId,
      credits: (existing?.credits || 0) + lot.credits,
      ...(lot.expiresAtMillis !== undefined && { expiresAtMillis: lot.expiresAtMillis }),
    });
  }
  return {
    trialCredits: first.trialCredits + second.trialCredits,
    purchasedCredits: first.purchasedCredits + second.purchasedCredits,
    promoLots: Array.from(promoLots.values()),
  };
}

export async function getCreditBalance(userId: string): Promise<CreditBalances> {
  assertUserId(userId);
  const db = getAdminDb();
  const userRef = db.collection("users").doc(userId);
  const now = Date.now();

  return db.runTransaction(async (transaction) => {
    const accountSnapshot = await transaction.get(userRef);
    if (!accountSnapshot.exists) {
      throw new CreditLedgerError("INVALID_ACCOUNT", "The credit account was not found.");
    }
    const accountData = accountSnapshot.data();
    const accountState = await loadAccountState(transaction, userId, now, accountData);
    assertAccountBalanceConsistent(accountData);
    writeExpirations(transaction, userId, accountState);
    if (!accountSnapshot.exists && accountState.balances.creditBalance === 0) {
      return accountState.balances;
    }
    if (
      accountData?.trialCredits !== accountState.balances.trialCredits ||
      accountData?.promoCredits !== accountState.balances.promoCredits ||
      accountData?.creditBalance !== accountState.balances.creditBalance
    ) {
      transaction.set(
        userRef,
        {
          ...accountState.balances,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return accountState.balances;
  });
}

export async function grantTrialCredits(
  userId: string,
  idempotencyKey: string
): Promise<{ granted: number; expiresAt: Date; alreadyGranted: boolean }> {
  assertUserId(userId);
  assertIdempotencyKey(idempotencyKey);
  const db = getAdminDb();
  const userRef = db.collection("users").doc(userId);
  const recordId = operationId(userId, idempotencyKey);
  const recordRef = getRecordRef(recordId);
  const accountSnapshot = await userRef.get();
  const phoneNumber = accountSnapshot.data()?.verifiedPhoneNumber;
  if (typeof phoneNumber !== "string" || !/^\+256[37]\d{8}$/.test(phoneNumber)) {
    throw new CreditLedgerError("PHONE_NOT_VERIFIED", "Verify a Ugandan phone number before claiming trial credits.");
  }
  const claimRef = db.collection("phone_claims").doc(getPhoneClaimDocumentId(phoneNumber));

  return db.runTransaction(async (transaction) => {
    const [currentAccount, recordSnapshot, claimSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(recordRef),
      transaction.get(claimRef),
    ]);
    const accountData = currentAccount.data();
    if (!currentAccount.exists || accountData?.phoneVerified !== true ||
      accountData.verifiedPhoneNumber !== phoneNumber) {
      throw new CreditLedgerError("ACCOUNT_NOT_VERIFIED", "Verify the account before granting trial credits.");
    }
    if (claimSnapshot.exists && claimSnapshot.data()?.userId !== userId) {
      throw new CreditLedgerError("PHONE_ALREADY_CLAIMED", "This phone number is already linked to another account.");
    }

    if (!claimSnapshot.exists) {
      const phoneMatches = await transaction.get(
        db.collection("users").where("verifiedPhoneNumber", "==", phoneNumber)
      );
      if (phoneMatches.docs.some((document) => document.id !== userId)) {
        throw new CreditLedgerError("PHONE_ALREADY_CLAIMED", "This phone number is already linked to another account.");
      }
      transaction.set(claimRef, {
        userId,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    const expiresAt = new Date(Date.now() + TRIAL_DURATION_MS);
    if (recordSnapshot.exists) {
      validateExistingOperation(recordSnapshot.data()!, {
        type: "grant",
        amount: TRIAL_CREDITS,
        bucket: "trial",
      });
      const previousExpiry = toMillis(recordSnapshot.data()?.expiresAt);
      return {
        granted: 0,
        expiresAt: new Date(previousExpiry ?? expiresAt.getTime()),
        alreadyGranted: true,
      };
    }

    if (accountData.trialGrantedAt) {
      throw new CreditLedgerError("TRIAL_ALREADY_GRANTED", "Trial credits have already been granted.");
    }

    const currentBalances = getAccountBalances(accountData);
    assertAccountBalanceConsistent(accountData);
    const timestamp = FieldValue.serverTimestamp();
    transaction.set(
      userRef,
      {
        trialCredits: currentBalances.trialCredits + TRIAL_CREDITS,
        promoCredits: currentBalances.promoCredits,
        purchasedCredits: currentBalances.purchasedCredits,
        creditBalance: currentBalances.creditBalance + TRIAL_CREDITS,
        trialExpiresAt: Timestamp.fromDate(expiresAt),
        trialGrantedAt: timestamp,
        updatedAt: timestamp,
      },
      { merge: true }
    );
    transaction.create(recordRef, {
      userId,
      type: "grant" satisfies CreditOperationType,
      status: "completed",
      bucket: "trial" satisfies CreditBucket,
      amount: TRIAL_CREDITS,
      idempotencyKey,
      expiresAt: Timestamp.fromDate(expiresAt),
      createdAt: timestamp,
    });
    return { granted: TRIAL_CREDITS, expiresAt, alreadyGranted: false };
  });
}

export async function grantPromoCredits(input: {
  userId: string;
  amount: number;
  idempotencyKey: string;
  expiresAt: Date | null;
}): Promise<{ granted: number; creditBalance: number }> {
  assertUserId(input.userId);
  assertPositiveInteger(input.amount, "Grant amount");
  assertIdempotencyKey(input.idempotencyKey);
  if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
    throw new CreditLedgerError("INVALID_EXPIRY", "Promotional credits must expire in the future.");
  }
  const db = getAdminDb();
  const userRef = db.collection("users").doc(input.userId);
  const recordId = operationId(input.userId, input.idempotencyKey);
  const recordRef = getRecordRef(recordId);
  const bucketRef = userRef.collection("credit_buckets").doc(recordId);

  return db.runTransaction(async (transaction) => {
    const [accountSnapshot, recordSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(recordRef),
    ]);
    if (recordSnapshot.exists) {
      validateExistingOperation(recordSnapshot.data()!, {
        type: "grant",
        amount: input.amount,
        bucket: "promo",
      });
      return {
        granted: input.amount,
        creditBalance: readCredits(accountSnapshot.data()?.creditBalance, "total"),
      };
    }

    const accountData = accountSnapshot.data();
    const currentBalances = getAccountBalances(accountData);
    assertAccountBalanceConsistent(accountData);
    const timestamp = FieldValue.serverTimestamp();
    const expiry = input.expiresAt
      ? Timestamp.fromDate(input.expiresAt)
      : null;
    transaction.set(
      userRef,
      {
        promoCredits: currentBalances.promoCredits + input.amount,
        creditBalance: currentBalances.creditBalance + input.amount,
        updatedAt: timestamp,
      },
      { merge: true }
    );
    transaction.create(bucketRef, {
      type: "promo",
      grantedCredits: input.amount,
      remainingCredits: input.amount,
      expiresAt: expiry,
      status: "active",
      idempotencyKey: input.idempotencyKey,
      createdAt: timestamp,
    });
    transaction.create(recordRef, {
      userId: input.userId,
      type: "grant" satisfies CreditOperationType,
      status: "completed",
      bucket: "promo" satisfies CreditBucket,
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      expiresAt: expiry,
      createdAt: timestamp,
    });
    return {
      granted: input.amount,
      creditBalance: currentBalances.creditBalance + input.amount,
    };
  });
}

export async function grantPurchasedCredits(input: {
  userId: string;
  amount: number;
  idempotencyKey: string;
  paymentReference: string;
  marzPayConfirmation?: {
    providerTransactionId: string;
    providerStatus: string;
    webhookPayload?: string;
  };
}): Promise<{ granted: number; creditBalance: number }> {
  assertUserId(input.userId);
  assertPositiveInteger(input.amount, "Grant amount");
  assertIdempotencyKey(input.idempotencyKey);
  if (!input.paymentReference.trim()) {
    throw new CreditLedgerError("INVALID_PAYMENT_REFERENCE", "A payment reference is required.");
  }
  const db = getAdminDb();
  const userRef = db.collection("users").doc(input.userId);
  const recordId = operationId(input.userId, input.idempotencyKey);
  const recordRef = getRecordRef(recordId);
  const paymentRef = input.marzPayConfirmation
    ? db.collection("payments").doc(input.paymentReference)
    : null;

  return db.runTransaction(async (transaction) => {
    const [accountSnapshot, recordSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(recordRef),
    ]);
    const paymentSnapshot = paymentRef ? await transaction.get(paymentRef) : null;
    const paymentData = paymentSnapshot?.data();
    if (paymentRef && (
      !paymentSnapshot?.exists ||
      paymentData?.userId !== input.userId ||
      paymentData?.reference !== input.paymentReference ||
      paymentData?.provider !== "marzpay" ||
      paymentData?.amountUgx <= 0 ||
      paymentData?.credits !== input.amount ||
      (paymentData?.providerTransactionId &&
        paymentData.providerTransactionId !== input.marzPayConfirmation?.providerTransactionId)
    )) {
      throw new CreditLedgerError("INVALID_PAYMENT", "The confirmed payment does not match the credit grant.");
    }

    if (recordSnapshot.exists) {
      validateExistingOperation(recordSnapshot.data()!, {
        type: "purchase",
        amount: input.amount,
        bucket: "purchased",
      });
      if (paymentRef && input.marzPayConfirmation) {
        const timestamp = FieldValue.serverTimestamp();
        transaction.set(paymentRef, {
          status: "successful",
          provider: "marzpay",
          providerTransactionId: input.marzPayConfirmation.providerTransactionId,
          providerStatus: input.marzPayConfirmation.providerStatus,
          ...(input.marzPayConfirmation.webhookPayload && {
            lastWebhookPayload: input.marzPayConfirmation.webhookPayload,
            lastWebhookReceivedAt: timestamp,
          }),
          updatedAt: timestamp,
        }, { merge: true });
      }
      return {
        granted: input.amount,
        creditBalance: readCredits(accountSnapshot.data()?.creditBalance, "total"),
      };
    }

    const accountData = accountSnapshot.data();
    const currentBalances = getAccountBalances(accountData);
    assertAccountBalanceConsistent(accountData);
    const timestamp = FieldValue.serverTimestamp();
    transaction.set(
      userRef,
      {
        purchasedCredits: currentBalances.purchasedCredits + input.amount,
        creditBalance: currentBalances.creditBalance + input.amount,
        updatedAt: timestamp,
      },
      { merge: true }
    );
    transaction.create(recordRef, {
      userId: input.userId,
      type: "purchase" satisfies CreditOperationType,
      status: "completed",
      bucket: "purchased" satisfies CreditBucket,
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      paymentReference: input.paymentReference,
      createdAt: timestamp,
    });
    if (paymentRef && input.marzPayConfirmation) {
      transaction.set(paymentRef, {
        status: "successful",
        provider: "marzpay",
        providerTransactionId: input.marzPayConfirmation.providerTransactionId,
        providerStatus: input.marzPayConfirmation.providerStatus,
        ...(input.marzPayConfirmation.webhookPayload && {
          lastWebhookPayload: input.marzPayConfirmation.webhookPayload,
          lastWebhookReceivedAt: timestamp,
        }),
        updatedAt: timestamp,
      }, { merge: true });
    }
    return {
      granted: input.amount,
      creditBalance: currentBalances.creditBalance + input.amount,
    };
  });
}

export async function reserveCredits(input: {
  userId: string;
  amount: number;
  operation: string;
  idempotencyKey: string;
  purchasedOnly?: boolean;
}): Promise<CreditReservationResult> {
  assertUserId(input.userId);
  assertPositiveInteger(input.amount, "Reservation amount");
  assertIdempotencyKey(input.idempotencyKey);
  if (!input.operation.trim()) {
    throw new CreditLedgerError("INVALID_OPERATION", "A credit operation name is required.");
  }
  const db = getAdminDb();
  const userRef = db.collection("users").doc(input.userId);
  const recordId = operationId(input.userId, input.idempotencyKey);
  const recordRef = getRecordRef(recordId);
  const now = Date.now();

  return db.runTransaction(async (transaction) => {
    const [accountSnapshot, recordSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(recordRef),
    ]);
    const accountData = accountSnapshot.data();
    if (
      accountData?.acceptedTermsVersion !== CURRENT_TERMS_VERSION ||
      accountData.acceptedTermsAt === undefined ||
      accountData.acceptedTermsAt === null
    ) {
      throw new CreditLedgerError(
        "TERMS_REQUIRED",
        "Accept the current Terms of Service before using credits."
      );
    }

    if (recordSnapshot.exists) {
      const record = recordSnapshot.data()!;
      validateExistingOperation(record, {
        type: "reservation",
        amount: input.amount,
        operation: input.operation,
      });
      if (record.status === "released" || record.status === "refunded") {
        throw new CreditLedgerError("RESERVATION_CLOSED", "This idempotency key belongs to a closed reservation.");
      }
      return {
        reservationId: recordId,
        amount: input.amount,
        allocations: record.allocations as CreditAllocation,
        status: record.status as CreditReservation["status"],
        result: record.result,
        isNew: false,
      };
    }

    assertAccountBalanceConsistent(accountData);
    const accountState = await loadAccountState(transaction, input.userId, now, accountData);
    const allocation = allocateCreditBuckets({
      amount: input.amount,
      trialCredits: input.purchasedOnly ? 0 : accountState.balances.trialCredits,
      purchasedCredits: accountState.balances.purchasedCredits,
      promoLots: input.purchasedOnly
        ? []
        : accountState.activePromoLots.map((lot) => ({
            bucketId: lot.id,
            remainingCredits: lot.remainingCredits,
            expiresAtMillis: lot.expiresAtMillis,
          })),
    });
    if (!allocation) {
      throw new CreditLedgerError(
        "INSUFFICIENT_CREDITS",
        input.purchasedOnly
          ? "This feature requires purchased credits. Top up with Etomu Pay to continue."
          : "There are not enough credits for this operation.",
        {
          requiredCredits: input.amount,
          availableCredits: input.purchasedOnly
            ? accountState.balances.purchasedCredits
            : accountState.balances.creditBalance,
        }
      );
    }

    writeExpirations(transaction, input.userId, accountState);
    const promoSpent = getAllocationPromoTotal(allocation);
    const nextBalances: CreditBalances = {
      trialCredits: accountState.balances.trialCredits - allocation.trialCredits,
      promoCredits: accountState.balances.promoCredits - promoSpent,
      purchasedCredits: accountState.balances.purchasedCredits - allocation.purchasedCredits,
      creditBalance: accountState.balances.creditBalance - input.amount,
    };
    for (const promoAllocation of allocation.promoLots) {
      const lot = accountState.activePromoLots.find((entry) => entry.id === promoAllocation.bucketId);
      if (!lot) {
        throw new CreditLedgerError("INVALID_ACCOUNT", "A promotional credit bucket could not be found.");
      }
      const remainingCredits = lot.remainingCredits - promoAllocation.credits;
      transaction.update(lot.ref, {
        remainingCredits,
        status: remainingCredits === 0 ? "spent" : "active",
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.set(
      userRef,
      {
        ...nextBalances,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    transaction.create(recordRef, {
      userId: input.userId,
      type: "reservation" satisfies CreditOperationType,
      status: "reserved",
      amount: input.amount,
      operation: input.operation,
      idempotencyKey: input.idempotencyKey,
      allocations: allocation,
      ...(input.purchasedOnly && { purchasedOnly: true }),
      createdAt: FieldValue.serverTimestamp(),
    });
    return {
      reservationId: recordId,
      amount: input.amount,
      allocations: allocation,
      status: "reserved",
      isNew: true,
    };
  });
}

async function getReservation(
  transaction: Transaction,
  userId: string,
  reservationId: string
): Promise<{ ref: DocumentReference; data: CreditReservation }> {
  const ref = getRecordRef(reservationId);
  const snapshot = await transaction.get(ref);
  if (!snapshot.exists) {
    throw new CreditLedgerError("RESERVATION_NOT_FOUND", "The credit reservation was not found.");
  }
  const data = snapshot.data() as CreditReservation;
  if (data.userId !== userId || data.type !== "reservation") {
    throw new CreditLedgerError("RESERVATION_NOT_FOUND", "The credit reservation was not found.");
  }
  return { ref, data };
}

export async function settleCredits(
  userId: string,
  reservationId: string,
  result?: unknown,
  commit?: (transaction: Transaction) => void | Promise<void>,
  aiUsage?: AiUsageLogData
): Promise<void> {
  assertUserId(userId);
  const db = getAdminDb();
  const settleRef = getRecordRef(`${reservationId}_settled`);

  await db.runTransaction(async (transaction) => {
    const reservation = await getReservation(transaction, userId, reservationId);
    const settleSnapshot = await transaction.get(settleRef);
    if (settleSnapshot.exists || reservation.data.status === "settled") return;
    if (reservation.data.status !== "reserved") {
      throw new CreditLedgerError("RESERVATION_CLOSED", "This credit reservation is no longer active.");
    }

    const chargedAmount = aiUsage?.creditsCharged ?? reservation.data.amount;
    assertPositiveInteger(chargedAmount, "Settled charge");
    const chargedFromReservation = Math.min(chargedAmount, reservation.data.amount);
    const split = splitCreditAllocation(reservation.data.allocations, chargedFromReservation);
    const extraAmount = chargedAmount - chargedFromReservation;
    let extraAllocation: CreditAllocation = { trialCredits: 0, purchasedCredits: 0, promoLots: [] };
    let returnedAmount = 0;
    let applyCreditAdjustment: (() => void) | undefined;

    if (chargedAmount !== reservation.data.amount) {
      const userRef = getUserRef(userId);
      const accountSnapshot = await transaction.get(userRef);
      const accountData = accountSnapshot.data();
      assertAccountBalanceConsistent(accountData);
      const accountState = await loadAccountState(transaction, userId, Date.now(), accountData);
      if (extraAmount > 0) {
        const purchasedOnly = (reservation.data as CreditReservation & { purchasedOnly?: boolean }).purchasedOnly === true;
        const allocation = allocateCreditBuckets({
          amount: extraAmount,
          trialCredits: purchasedOnly ? 0 : accountState.balances.trialCredits,
          purchasedCredits: accountState.balances.purchasedCredits,
          promoLots: purchasedOnly
            ? []
            : accountState.activePromoLots.map((lot) => ({
                bucketId: lot.id,
                remainingCredits: lot.remainingCredits,
                expiresAtMillis: lot.expiresAtMillis,
              })),
        });
        if (!allocation) {
          throw new CreditLedgerError(
            "INSUFFICIENT_CREDITS",
            "The actual AI usage cost exceeds the available credit balance. Add credits and retry.",
            {
              requiredCredits: extraAmount,
              availableCredits: accountState.balances.creditBalance,
            }
          );
        }
        extraAllocation = allocation;
      }

      const promoDeltas = new Map<string, number>();
      for (const lot of split.returned.promoLots) {
        promoDeltas.set(lot.bucketId, (promoDeltas.get(lot.bucketId) || 0) + lot.credits);
      }
      for (const lot of extraAllocation.promoLots) {
        promoDeltas.set(lot.bucketId, (promoDeltas.get(lot.bucketId) || 0) - lot.credits);
      }
      const promoSnapshots = new Map<string, DocumentSnapshot>();
      for (const bucketId of Array.from(promoDeltas.keys())) {
        const snapshot = await transaction.get(userRef.collection("credit_buckets").doc(bucketId));
        if (!snapshot.exists) {
          throw new CreditLedgerError("INVALID_ACCOUNT", "A promotional credit bucket could not be found.");
        }
        promoSnapshots.set(bucketId, snapshot);
      }

      const returnedPromoCredits = getAllocationPromoTotal(split.returned);
      const extraPromoCredits = getAllocationPromoTotal(extraAllocation);
      returnedAmount = getAllocationTotal(split.returned);
      applyCreditAdjustment = () => {
        writeExpirations(transaction, userId, accountState);
        for (const [bucketId, delta] of Array.from(promoDeltas.entries())) {
          if (!delta) continue;
          const snapshot = promoSnapshots.get(bucketId)!;
          const remainingCredits = readCredits(snapshot.data().remainingCredits, `promo lot ${bucketId}`) + delta;
          if (remainingCredits < 0) {
            throw new CreditLedgerError("INVALID_ACCOUNT", "A promotional credit balance cannot become negative.");
          }
          transaction.update(snapshot.ref, {
            remainingCredits,
            status: remainingCredits === 0 ? "spent" : "active",
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        transaction.set(userRef, {
          trialCredits: accountState.balances.trialCredits +
            split.returned.trialCredits - extraAllocation.trialCredits,
          promoCredits: accountState.balances.promoCredits + returnedPromoCredits - extraPromoCredits,
          purchasedCredits: accountState.balances.purchasedCredits +
            split.returned.purchasedCredits - extraAllocation.purchasedCredits,
          creditBalance: accountState.balances.creditBalance + returnedAmount - extraAmount,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      };
    }

    const settledAllocations = mergeCreditAllocations(split.charged, extraAllocation);
    await commit?.(transaction);
    applyCreditAdjustment?.();
    transaction.update(reservation.ref, {
      status: "settled",
      settledAmount: chargedAmount,
      settledAllocations,
      settledAt: FieldValue.serverTimestamp(),
      ...(result !== undefined && { result }),
    });
    transaction.create(settleRef, {
      userId,
      type: "deduction" satisfies CreditOperationType,
      status: "completed",
      amount: chargedAmount,
      operation: reservation.data.operation,
      reservationId,
      allocations: settledAllocations,
      createdAt: FieldValue.serverTimestamp(),
    });
    if (returnedAmount > 0) {
      transaction.create(getRecordRef(`${reservationId}_unused`), {
        userId,
        type: "refund" satisfies CreditOperationType,
        status: "completed",
        amount: returnedAmount,
        reservationId,
        allocations: split.returned,
        reason: "unused-ai-usage-reservation",
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    if (aiUsage) {
      transaction.create(db.collection("ai_usage_logs").doc(reservationId), {
        userId,
        reservationId,
        operation: reservation.data.operation,
        ...aiUsage,
        creditsCharged: chargedAmount,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });
}

async function restoreReservation(
  userId: string,
  reservationId: string,
  mode: "release" | "refund"
): Promise<void> {
  assertUserId(userId);
  const db = getAdminDb();
  const userRef = db.collection("users").doc(userId);
  const actionRef = getRecordRef(`${reservationId}_${mode}`);

  await db.runTransaction(async (transaction) => {
    const reservation = await getReservation(transaction, userId, reservationId);
    const actionSnapshot = await transaction.get(actionRef);
    if (actionSnapshot.exists) return;
    const expectedStatus = mode === "release" ? "reserved" : "settled";
    if (reservation.data.status !== expectedStatus) {
      if (
        (mode === "release" && reservation.data.status === "released") ||
        (mode === "refund" && reservation.data.status === "refunded")
      ) {
        return;
      }
      throw new CreditLedgerError(
        "RESERVATION_CLOSED",
        mode === "release"
          ? "Only an active reservation can be released."
          : "Only a settled reservation can be refunded."
      );
    }

    const accountSnapshot = await transaction.get(userRef);
    if (!accountSnapshot.exists) {
      throw new CreditLedgerError("INVALID_ACCOUNT", "The credit account was not found.");
    }
    const promoRefs = reservation.data.allocations.promoLots.map((lot) =>
      userRef.collection("credit_buckets").doc(lot.bucketId)
    );
    const promoSnapshots = await Promise.all(promoRefs.map((ref) => transaction.get(ref)));
    if (promoSnapshots.some((snapshot) => !snapshot.exists)) {
      throw new CreditLedgerError("INVALID_ACCOUNT", "A reserved promotional credit bucket is missing.");
    }

    const accountData = accountSnapshot.data()!;
    const currentBalances = getAccountBalances(accountData);
    const restoredPromoCredits = getAllocationPromoTotal(reservation.data.allocations);
    const restoredAmount =
      reservation.data.allocations.trialCredits +
      reservation.data.allocations.purchasedCredits +
      restoredPromoCredits;
    if (restoredAmount !== reservation.data.amount) {
      throw new CreditLedgerError("INVALID_RESERVATION", "The reservation bucket amounts do not match.");
    }

    promoSnapshots.forEach((snapshot, index) => {
      const promoAllocation = reservation.data.allocations.promoLots[index];
      const currentRemaining = readCredits(snapshot.data()?.remainingCredits, "promo");
      transaction.update(snapshot.ref, {
        remainingCredits: currentRemaining + promoAllocation.credits,
        status: "active",
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    transaction.update(userRef, {
      trialCredits: currentBalances.trialCredits + reservation.data.allocations.trialCredits,
      promoCredits: currentBalances.promoCredits + restoredPromoCredits,
      purchasedCredits: currentBalances.purchasedCredits + reservation.data.allocations.purchasedCredits,
      creditBalance: currentBalances.creditBalance + restoredAmount,
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(reservation.ref, {
      status: mode === "release" ? "released" : "refunded",
      [`${mode}dAt`]: FieldValue.serverTimestamp(),
    });
    transaction.create(actionRef, {
      userId,
      type: mode satisfies CreditOperationType,
      status: "completed",
      amount: restoredAmount,
      reservationId,
      allocations: reservation.data.allocations,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
}

export function releaseCredits(userId: string, reservationId: string): Promise<void> {
  return restoreReservation(userId, reservationId, "release");
}

export function refundCredits(userId: string, reservationId: string): Promise<void> {
  return restoreReservation(userId, reservationId, "refund");
}
