import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Terms of Service | Etomu",
  description: "Read the Terms of Service for using the Etomu academic research workspace.",
};

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 pt-20 pb-16 px-4 sm:px-8">
        <div className="max-w-3xl mx-auto animate-in slide-in-from-bottom-4 fade-in duration-700">
          <h1 className="text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter mb-4">
            Terms of Service
          </h1>
          <p className="text-gray-500 font-medium leading-relaxed">
            By accessing or using Etomu, you agree to be bound by these terms. Please read them carefully.
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-3xl mx-auto px-4 sm:px-8 mt-12 space-y-12 animate-in fade-in duration-700 delay-100">
        
        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">1. Academic Integrity</h2>
          <p className="text-gray-600 leading-relaxed mb-4">
            Etomu is designed to be an assistive workspace for formatting, topic generation, and structural guidance. It is <strong className="text-gray-900">not</strong> a replacement for original academic thought.
          </p>
          <ul className="list-disc pl-5 space-y-3 text-gray-600 leading-relaxed">
            <li>You are solely responsible for ensuring that your final submissions adhere to your institution&apos;s academic integrity and plagiarism policies.</li>
            <li>AI features provide research and writing assistance; they do not replace your judgment, source verification, or institutional approval.</li>
            <li>Google Gemini may process the text or documents you submit for the specific AI operation you request. You remain responsible for having permission to submit that material.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">2. Payments and Credits</h2>
          <p className="text-gray-600 leading-relaxed mb-4">
            Credit-based features show their credit cost before use. Credit packages are one-time UGX purchases through MarzPay Mobile Money; Etomu does not require a recurring subscription. The server confirms a payment with MarzPay before adding purchased credits.
          </p>
          <ul className="list-disc pl-5 space-y-3 text-gray-600 leading-relaxed">
            <li>Do not treat a payment request or a client-side success screen as proof of payment; access is subject to confirmation by the payment provider.</li>
            <li>Trial and promotional credits may expire as disclosed. Purchased credits do not routinely expire. Credits have no cash value and are not transferable.</li>
            <li>One 150-credit trial grant is available after phone verification and expires after 14 days. A verified phone number can receive the trial grant only once across accounts.</li>
            <li>Credits reserved for an operation are charged only when that operation succeeds; failed operations release or refund the reservation.</li>
            <li>Refund requests for duplicate charges or a verified technical failure are handled under the Refund Policy.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">3. Third-Party Services and Data</h2>
          <p className="text-gray-600 leading-relaxed">
            Firebase provides authentication, database, and file storage. MarzSMS delivers phone-verification messages, and MarzPay processes Mobile Money collections. Information required by a feature may be sent to the relevant provider and is subject to that provider&apos;s terms and privacy practices. See the Privacy Policy for details.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">4. Intellectual Property</h2>
          <p className="text-gray-600 leading-relaxed">
            You retain full ownership of all original data, documents, and concepts you input into Etomu. Etomu claims no ownership over your academic research or the specific outputs generated within your private workspace. The Etomu platform, its code, and its branding remain the intellectual property of Etomu.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">5. Limitation of Liability</h2>
          <p className="text-gray-600 leading-relaxed">
            Etomu is provided &quot;as is.&quot; AI-generated content, citations, document extraction, and similarity or AI-detection analysis may be incomplete or incorrect. We do not guarantee detector scores, supervisor approval, grades, or institutional outcomes. Review and verify all material and follow your institution&apos;s academic integrity rules before submission.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">6. Account Termination</h2>
          <p className="text-gray-600 leading-relaxed">
            We reserve the right to suspend or terminate accounts that abuse our systems, attempt to bypass payment gateways, or violate these terms of service without prior notice.
          </p>
        </section>

      </div>
    </main>
  );
}
