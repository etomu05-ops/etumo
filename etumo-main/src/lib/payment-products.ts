import { CREDIT_PACKAGES } from "@/lib/pricing";

export const PAYMENT_PRODUCTS = {
  credit_starter: {
    name: CREDIT_PACKAGES.starter.name,
    amountUgx: CREDIT_PACKAGES.starter.priceUgx,
    credits: CREDIT_PACKAGES.starter.credits,
    packageId: "starter",
    kind: "credits",
  },
  credit_standard: {
    name: CREDIT_PACKAGES.standard.name,
    amountUgx: CREDIT_PACKAGES.standard.priceUgx,
    credits: CREDIT_PACKAGES.standard.credits,
    packageId: "standard",
    kind: "credits",
  },
  credit_plus: {
    name: CREDIT_PACKAGES.plus.name,
    amountUgx: CREDIT_PACKAGES.plus.priceUgx,
    credits: CREDIT_PACKAGES.plus.credits,
    packageId: "plus",
    kind: "credits",
  },
  credit_research: {
    name: CREDIT_PACKAGES.research.name,
    amountUgx: CREDIT_PACKAGES.research.priceUgx,
    credits: CREDIT_PACKAGES.research.credits,
    packageId: "research",
    kind: "credits",
  },
  instrument_publish: {
    name: "Research instrument deployment",
    amountUgx: 10_000,
    credits: 0,
    kind: "service",
  },
  originality_text_100: {
    name: "100 text-processing requests",
    amountUgx: 10_000,
    credits: 0,
    kind: "service",
  },
  document_remediation: {
    name: "Document processing",
    amountUgx: 15_000,
    credits: 0,
    kind: "service",
  },
} as const;

export type PaymentProductId = keyof typeof PAYMENT_PRODUCTS;

export function getPaymentProduct(productId: unknown) {
  if (typeof productId !== "string" || !Object.prototype.hasOwnProperty.call(PAYMENT_PRODUCTS, productId)) {
    return null;
  }
  return PAYMENT_PRODUCTS[productId as PaymentProductId];
}
