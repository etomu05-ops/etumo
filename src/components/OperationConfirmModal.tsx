"use client";

import Link from "next/link";
import { CREDIT_PACKAGES } from "@/lib/pricing";

export interface OperationQuote {
  operation: string;
  action: string;
  requiredCredits: number;
  currentBalance: number;
  remainingBalance: number;
}

interface OperationConfirmModalProps {
  quote: OperationQuote | null;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function OperationConfirmModal({
  quote,
  loading = false,
  onConfirm,
  onCancel,
}: OperationConfirmModalProps) {
  if (!quote) return null;
  const insufficient = quote.currentBalance < quote.requiredCredits;
  const tokenBilled = [
    "generate-section",
    "supervisor-revision",
    "guideline-parse",
    "highlight-edit",
    "document-analysis",
  ].includes(quote.operation);

  return (
    <div
      className="fixed inset-0 z-[350] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="operation-confirm-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <h2 id="operation-confirm-title" className="text-xl font-black text-gray-900">
          Confirm credit operation
        </h2>
        <p className="mt-3 text-sm font-semibold text-gray-800">{quote.action}</p>
        <dl className="mt-4 space-y-2 rounded-xl bg-gray-50 p-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-gray-500">{tokenBilled ? "Credits reserved" : "Operation cost"}</dt>
            <dd className="font-bold text-gray-900">{quote.requiredCredits} credits</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-gray-500">Current balance</dt>
            <dd className="font-bold text-gray-900">{quote.currentBalance} credits</dd>
          </div>
          {!insufficient && (
            <div className="flex justify-between gap-4">
              <dt className="text-gray-500">After success</dt>
              <dd className="font-bold text-gray-900">{quote.remainingBalance} credits</dd>
            </div>
          )}
        </dl>
        <p className="mt-4 text-xs leading-relaxed text-gray-500">
          {tokenBilled
            ? "Final AI charges use Gemini tokens consumed, multiplied by 3.6 and converted to credits. The final charge may differ from this reservation; unused reserved credits are returned."
            : "Review and verify all generated material and citations. Credits are charged only if the operation succeeds."}
        </p>
        {insufficient && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-semibold text-amber-900">
              Not enough credits. Your saved work and free watermarked exports remain available.
            </p>
            <p className="mt-3 text-xs font-bold uppercase tracking-wide text-amber-900">Available credit packages</p>
            <ul className="mt-2 grid grid-cols-2 gap-2 text-xs text-gray-700">
              {Object.values(CREDIT_PACKAGES).map((creditPackage) => (
                <li key={creditPackage.name} className="rounded-lg bg-white p-2">
                  <span className="block font-bold">{creditPackage.name} · {creditPackage.credits} credits</span>
                  <span>{creditPackage.priceUgx.toLocaleString("en-UG")} UGX</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-amber-900">
              Credit packages are available through one-time MarzPay Mobile Money checkout.{" "}
              <Link href="/pricing" className="font-bold underline">Choose a package</Link>
            </p>
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="rounded-lg px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading || insufficient}
            className="rounded-lg bg-black px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
          >
            {loading ? "Processing..." : "Confirm and continue"}
          </button>
        </div>
      </div>
    </div>
  );
}
