export type TimestampValue = Date | number | { seconds: number; nanoseconds: number };

export interface UserCreditAccount {
  trialCredits: number;
  promoCredits: number;
  purchasedCredits: number;
  creditBalance: number;
  trialExpiresAt?: TimestampValue;
  acceptedTermsAt?: TimestampValue;
}

export type CreditBucket = "trial" | "promo" | "purchased";

export type CreditTransactionType =
  | "grant"
  | "purchase"
  | "reservation"
  | "deduction"
  | "refund"
  | "release"
  | "expiration";

export interface CreditTransaction {
  userId: string;
  type: CreditTransactionType;
  status: "pending" | "reserved" | "completed" | "settled" | "released" | "refunded" | "expired" | "failed";
  amount: number;
  bucket?: CreditBucket;
  buckets?: Partial<Record<CreditBucket, number>>;
  allocations?: CreditReservationAllocation;
  operation?: string;
  idempotencyKey?: string;
  paymentReference?: string;
  reservationId?: string;
  sourceBucketId?: string;
  expiresAt?: TimestampValue | null;
  createdAt: TimestampValue;
}

export interface CreditReservationAllocation {
  trialCredits: number;
  purchasedCredits: number;
  promoLots: Array<{ bucketId: string; credits: number }>;
}

export interface PromoCreditBucket {
  grantedCredits: number;
  remainingCredits: number;
  expiresAt: TimestampValue | null;
  status: "active" | "spent" | "expired";
}

export type PaymentStatus = "pending" | "successful" | "failed" | "cancelled";

export interface PaymentRecord {
  userId: string;
  reference: string;
  providerTransactionId?: string;
  provider: "marzpay";
  productId: string;
  packageId?: string;
  amountUgx: number;
  credits: number;
  phoneNumber: string;
  status: PaymentStatus;
  createdAt: TimestampValue;
  updatedAt?: TimestampValue;
}

export interface GuidelineSection {
  id: string;
  title: string;
  order: number;
  requiredSubheadings?: string[];
  instructions?: string;
  rubric?: string[];
  targetWordCount?: number | { min?: number; max?: number };
}

export interface GuidelinesFormattingRules {
  fontFamily?: string;
  fontSizePt?: number;
  lineSpacing?: number;
  alignment?: "left" | "center" | "right" | "justify";
  firstLineIndentInches?: number;
  marginsInches?: { top?: number; right?: number; bottom?: number; left?: number };
  additionalRules?: string[];
}

export interface GuidelinesProfile {
  version: 1;
  sections: GuidelineSection[];
  citationStyle?: string;
  complianceRules?: string[];
  formattingRules: GuidelinesFormattingRules;
  sourceFileName?: string;
  parsedAt?: TimestampValue;
}

export interface EditorMark {
  type: string;
  attrs?: Record<string, string | number | boolean | null>;
}

export interface EditorNode {
  type: string;
  attrs?: Record<string, string | number | boolean | null>;
  content?: EditorNode[];
  marks?: EditorMark[];
  text?: string;
}

export interface EditorDocument extends EditorNode {
  type: "doc";
  content: EditorNode[];
}

export interface ProjectSection {
  sectionId: string;
  title: string;
  contentJson: EditorDocument;
  updatedAt: TimestampValue;
}
