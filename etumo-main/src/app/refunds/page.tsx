import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Refund Policy | Etomu",
  description: "Understand Etomu's credit and payment review policy for AI operations and document exports.",
};

export default function RefundsPage() {
  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 pt-20 pb-16 px-4 sm:px-8">
        <div className="max-w-3xl mx-auto animate-in slide-in-from-bottom-4 fade-in duration-700">
          <h1 className="text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter mb-4">
            Refund Policy
          </h1>
          <p className="text-gray-500 font-medium leading-relaxed">
            This policy covers credit-based AI operations, document exports, and one-time UGX credit purchases through MarzPay Mobile Money.
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-3xl mx-auto px-4 sm:px-8 mt-12 space-y-12 animate-in fade-in duration-700 delay-100">
        
        <section className="bg-white p-8 rounded-2xl shadow-sm border border-gray-200">
          <h2 className="text-2xl font-bold text-gray-900 mb-4">The General Rule: No Refunds</h2>
          <p className="text-gray-600 leading-relaxed mb-4">
            Credits are reserved before a paid operation and charged only after it succeeds; failed operations release their reservation. A completed operation is not refundable merely because its output does not meet a user&apos;s expectations. If a purchase was duplicated or confirmed but credits were not delivered due to a verified technical failure, contact support for a review.
          </p>
          <p className="text-gray-600 leading-relaxed">
            The credit amount and service must be displayed before you confirm an operation. Keep any purchase reference and payment confirmation when requesting a review.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">Exceptions to the Rule</h2>
          <p className="text-gray-600 leading-relaxed mb-4">
            We will review account-credit correction or refund requests under the following technical circumstances:
          </p>
          <ul className="list-disc pl-5 space-y-3 text-gray-600 leading-relaxed">
            <li><strong className="text-gray-800">Duplicate Purchase:</strong> If the same credit purchase is confirmed more than once.</li>
            <li><strong className="text-gray-800">Undelivered Credits:</strong> If payment was confirmed but the purchased credits were not added to your account.</li>
            <li><strong className="text-gray-800">Failed Operation:</strong> If an operation fails after reserving credits and the reservation was not released or refunded.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">Academic Outcomes</h2>
          <p className="text-gray-600 leading-relaxed">
            We do not issue refunds based on academic outcomes. Etomu provides research and writing assistance; we cannot guarantee grades, supervisor approvals, or detector scores.
          </p>
        </section>

        <section className="bg-gray-100 p-6 rounded-2xl border border-gray-200 mt-8">
          <h3 className="font-bold text-gray-900 mb-2">How to Request a Review</h3>
          <p className="text-sm text-gray-600 mb-4">
            If you believe you were affected by a technical failure or duplicate charge, contact support with the MarzPay payment reference and relevant details so the transaction can be checked with the payment provider.
          </p>
          <a href="mailto:support@etomu.com" className="inline-block bg-black text-white font-bold py-3 px-6 rounded-lg text-sm hover:bg-gray-800 transition-colors shadow-sm">
            Contact Support
          </a>
        </section>

      </div>
    </main>
  );
}
