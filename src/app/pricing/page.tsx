"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { auth } from "@/lib/firebase";
import { onAuthStateChanged } from "firebase/auth";
import PaymentModal from "@/components/PaymentModal";
import SmsVerificationGate from "@/components/SmsVerificationGate";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";
import type { PaymentProductId } from "@/lib/payment-products";

const operationPrices = [
  {
    category: "Workspace",
    name: "AI drafting, chapter edits & Etomu AI project chat",
    price: "Token-based",
    creditType: "Trial or Purchased",
  },
  {
    category: "Workspace",
    name: "Guideline manual parsing",
    price: `${OPERATION_TARIFFS.guidelineParse} credits`,
    creditType: "Trial or Purchased",
  },
  {
    category: "Workspace",
    name: "Clean single-section DOCX export",
    price: `${OPERATION_TARIFFS.cleanSingleSectionExport} credits`,
    creditType: "Trial or Purchased",
  },
  {
    category: "Workspace",
    name: "Clean complete-document DOCX export",
    price: `${OPERATION_TARIFFS.cleanFullDocumentExport} credits`,
    creditType: "Trial or Purchased",
  },
  {
    category: "Workspace",
    name: "Watermarked draft DOCX export",
    price: "Free",
    creditType: "Free",
  },
  {
    category: "Originality Center",
    name: "Paste-text academic clarity / citation edit (max 8,000 chars)",
    price: `From ${OPERATION_TARIFFS.originalityPasteEditMin} credits`,
    creditType: "Trial or Purchased",
  },
  {
    category: "Originality Center",
    name: "Turnitin PDF report scan (similarity, AI score & sources)",
    price: `From ${OPERATION_TARIFFS.originalityReportScanMin} credits`,
    creditType: "Trial or Purchased",
  },
  {
    category: "Originality Center",
    name: "Full Turnitin PDF document revision",
    price: `From ${OPERATION_TARIFFS.originalityFullDocRevisionMin} credits`,
    creditType: "Purchased only",
  },
  {
    category: "Originality Center",
    name: "Clean revised DOCX export (no watermark)",
    price: `${OPERATION_TARIFFS.originalityCleanDocxExport} credits`,
    creditType: "Purchased only",
  },
  {
    category: "Originality Center",
    name: "Watermarked revised draft DOCX",
    price: "Free",
    creditType: "Free",
  },
  {
    category: "Data Collector",
    name: "Questionnaire / instrument generation",
    price: "Token-based",
    creditType: "Trial or Purchased",
  },
  {
    category: "Data Collector",
    name: "Instrument upload parsing",
    price: "Token-based",
    creditType: "Trial or Purchased",
  },
  {
    category: "Data Collector",
    name: "Field response AI summary",
    price: "Token-based",
    creditType: "Trial or Purchased",
  },
];

const packageBenefits: Record<string, string[]> = {
  starter: ["A few short chapter drafts", "One clean section export", "Guideline parsing"],
  standard: ["Several standard chapter drafts", "Clean document exports", "Academic revisions and analysis"],
  plus: ["A large research project", "Multiple clean exports", "Extra research and revision support"],
  research: ["A full research project", "Maximum writing flexibility", "Best value for repeated use"],
};

const packageProductIds: Record<string, PaymentProductId> = {
  Starter: "credit_starter",
  Standard: "credit_standard",
  Plus: "credit_plus",
  Research: "credit_research",
};

export default function PricingPage() {
  const router = useRouter();
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [currentPackageId, setCurrentPackageId] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<PaymentProductId | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedIn, setSignedIn] = useState(false);
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [verificationMessage, setVerificationMessage] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setSignedIn(Boolean(user));
      if (!user) {
        setLoading(false);
        return;
      }
      try {
        const idToken = await user.getIdToken();
        const response = await fetch("/api/credits/balance", {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await response.json();
        if (response.ok) {
          setCreditBalance(data.creditBalance);
          setPhoneVerified(data.phoneVerified === true);
          setCurrentPackageId(data.currentPackageId);
          if (new URLSearchParams(window.location.search).get("claimTrial") === "1" &&
            data.phoneVerified !== true) {
            setVerificationOpen(true);
          }
        }
      } finally {
        setLoading(false);
      }
    });
    return () => unsubscribe();
  }, []);

  const startCheckout = (productId: PaymentProductId) => {
    if (!auth.currentUser) {
      router.push("/login?redirect=/pricing");
      return;
    }
    setSelectedProduct(productId);
  };

  const claimTrialCredits = () => {
    if (!auth.currentUser) {
      router.push(`/login?redirect=${encodeURIComponent("/pricing?claimTrial=1")}`);
      return;
    }
    if (phoneVerified) {
      setVerificationMessage("Your phone is already verified. Your trial credits are included in the balance above.");
      return;
    }
    setVerificationOpen(true);
  };

  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans text-gray-900">
      {verificationOpen && (
        <SmsVerificationGate
          onCancel={() => setVerificationOpen(false)}
          onSuccess={async () => {
            setVerificationOpen(false);
            setPhoneVerified(true);
            setVerificationMessage("Phone verified. Checking your updated credit balance...");
            if (!auth.currentUser) return;
            try {
              const idToken = await auth.currentUser.getIdToken();
              const response = await fetch("/api/credits/balance", {
                headers: { Authorization: `Bearer ${idToken}` },
              });
              const data = await response.json();
              if (!response.ok) throw new Error("Unable to refresh your credit balance.");
              setCreditBalance(data.creditBalance);
              setPhoneVerified(data.phoneVerified === true);
              setVerificationMessage("Phone verified. Your trial credits are ready to use.");
            } catch (error) {
              console.error("Failed to refresh credits after verification:", error);
              setVerificationMessage("Phone verified. Refresh the page to see your updated credit balance.");
            }
          }}
        />
      )}
      {selectedProduct && (
        <PaymentModal
          productId={selectedProduct}
          description="One-time credit package purchase"
          onSuccess={async () => {
            setSelectedProduct(null);
            if (auth.currentUser) {
              const idToken = await auth.currentUser.getIdToken();
              const response = await fetch("/api/credits/balance", {
                headers: { Authorization: `Bearer ${idToken}` },
              });
              const data = await response.json();
              if (response.ok) {
                setCreditBalance(data.creditBalance);
                setCurrentPackageId(data.currentPackageId);
              }
            }
          }}
          onCancel={() => setSelectedProduct(null)}
        />
      )}

      <header className="border-b border-gray-200 bg-white px-4 py-14 text-center sm:px-8">
        <div className="mx-auto max-w-3xl">
          <span className="mb-5 inline-block rounded-full border border-blue-100 bg-blue-50 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-blue-700">
            Simple, pay as you go
          </span>
          <h1 className="mb-4 text-4xl font-black tracking-tight sm:text-5xl">Choose how much help you need</h1>
          <p className="mx-auto max-w-2xl leading-relaxed text-gray-600">
            You only buy credits. No recurring subscription. Your saved work and watermarked exports remain free.
          </p>
        </div>
      </header>

      <div className="mx-auto mt-10 max-w-6xl space-y-12 px-4 sm:px-8">
        {signedIn && (
          <section className="rounded-2xl border border-blue-200 bg-blue-50 p-5 sm:flex sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-blue-700">Your remaining credits</p>
              <p className="mt-1 text-3xl font-black text-gray-900">
                {loading ? "Checking..." : `${creditBalance?.toLocaleString() || 0} credits`}
              </p>
              {phoneVerified === false && (
                <p className="mt-1 text-sm text-blue-800">Verify your phone once to claim 150 free trial credits.</p>
              )}
            </div>
            {phoneVerified === false && (
              <button
                type="button"
                onClick={claimTrialCredits}
                className="mt-4 rounded-xl bg-black px-5 py-3 text-sm font-bold text-white hover:bg-gray-800 sm:mt-0"
              >
                Verify phone and claim
              </button>
            )}
          </section>
        )}
        {verificationMessage && (
          <p role="status" className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm font-semibold text-green-800">
            {verificationMessage}
          </p>
        )}

        <section>
          <h2 className="mb-2 text-2xl font-black">Plans</h2>
          <p className="mb-6 text-sm text-gray-600">Choose a one-time package when you need more credits.</p>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
            <article className={`relative rounded-2xl border bg-white p-5 shadow-sm ${!currentPackageId ? "border-2 border-blue-600 ring-4 ring-blue-50" : "border-gray-200"}`}>
              {!currentPackageId && (
                <span className="absolute right-3 top-3 rounded-full bg-blue-600 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                  Current plan
                </span>
              )}
              <p className="text-xs font-bold uppercase tracking-widest text-gray-500">Free</p>
              <h3 className="mt-2 text-xl font-black">Trial</h3>
              <p className="mt-2 text-3xl font-black">150</p>
              <p className="text-sm text-gray-500">credits for 14 days</p>
              <ul className="mt-5 space-y-2 text-sm text-gray-700">
                <li>✓ One-time phone verification</li>
                <li>✓ AI drafting and analysis</li>
                <li>✓ Free watermarked exports</li>
              </ul>
              <button
                type="button"
                onClick={claimTrialCredits}
                disabled={loading && signedIn}
                className="mt-6 block w-full rounded-xl border border-gray-300 px-4 py-3 text-center text-sm font-bold hover:bg-gray-50 disabled:opacity-50"
              >
                {phoneVerified ? "Trial claimed" : signedIn ? "Verify phone to claim" : "Claim free credits"}
              </button>
            </article>

            {Object.entries(CREDIT_PACKAGES).map(([key, bundle]) => {
              const isCurrent = currentPackageId === key;
              return (
                <article key={bundle.name} className={`relative rounded-2xl border bg-white p-5 shadow-sm ${isCurrent ? "border-2 border-blue-600 ring-4 ring-blue-50" : "border-gray-200"}`}>
                  {isCurrent && (
                    <span className="absolute right-3 top-3 rounded-full bg-blue-600 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                      Current plan
                    </span>
                  )}
                  <p className="text-xs font-bold uppercase tracking-widest text-gray-500">Credit package</p>
                  <h3 className="mt-2 text-xl font-black">{bundle.name}</h3>
                  <p className="mt-2 text-3xl font-black">{bundle.credits.toLocaleString()}</p>
                  <p className="text-sm text-gray-500">credits</p>
                  <ul className="mt-5 min-h-24 space-y-2 text-sm text-gray-700">
                    {packageBenefits[key].map((benefit) => <li key={benefit}>✓ {benefit}</li>)}
                  </ul>
                  <p className="mt-4 border-t border-gray-100 pt-4 text-lg font-black">UGX {bundle.priceUgx.toLocaleString()}</p>
                  <button
                    type="button"
                    onClick={() => startCheckout(packageProductIds[bundle.name])}
                    className={`mt-4 w-full rounded-xl px-4 py-3 text-sm font-bold ${key === "plus" ? "bg-[#d97706] text-white hover:bg-[#b45309]" : "bg-black text-white hover:bg-gray-800"}`}
                  >
                    Buy now
                  </button>
                </article>
              );
            })}
          </div>
        </section>

        <section>
          <h2 className="mb-2 text-2xl font-black">How AI credits &amp; eligibility work</h2>
          <p className="mb-6 text-sm text-gray-600">
            AI operations are charged from Gemini&apos;s reported input, output, and thinking tokens (provider cost multiplied by 3.6 and converted to credits). Your <strong>150 free trial credits</strong> can be used across Workspace drafting, Data Collector, paste-text edits, and Turnitin report scans. Full Turnitin PDF document revision and clean Originality DOCX exports require <strong>purchased credits</strong>.
          </p>
          <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="px-5 py-4">Feature</th>
                  <th className="px-5 py-4">Operation</th>
                  <th className="px-5 py-4">Credit Type</th>
                  <th className="px-5 py-4 text-right">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {operationPrices.map((item) => (
                  <tr key={`${item.category}-${item.name}`}>
                    <td className="px-5 py-4 text-xs font-bold uppercase tracking-wider text-gray-500">
                      {item.category}
                    </td>
                    <td className="px-5 py-4 text-gray-900">{item.name}</td>
                    <td className="px-5 py-4">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          item.creditType === "Purchased only"
                            ? "bg-amber-100 text-amber-900"
                            : item.creditType === "Free"
                              ? "bg-green-100 text-green-800"
                              : "bg-blue-50 text-blue-800"
                        }`}
                      >
                        {item.creditType}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right font-bold text-gray-900">
                      {item.price}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-2xl bg-white p-6 shadow-sm">
          <h2 className="text-xl font-black">Your research stays accessible</h2>
          <p className="mt-2 text-sm leading-relaxed text-gray-600">
            Running out of credits does not remove your account or saved work. You can continue viewing drafts
            and download watermarked copies for free.
          </p>
          <Link
            href="/workspace"
            className="mt-5 inline-block rounded-xl bg-black px-6 py-3 text-sm font-bold text-white hover:bg-gray-800"
          >
            Open workspace
          </Link>
        </section>
      </div>
    </main>
  );
}
