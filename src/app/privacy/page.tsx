import Link from "next/link";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Data We Collect | Etomu Privacy Policy",
  description: "Understand exactly what data Etomu collects, how we protect it, and how it is used to power your research workspace.",
};

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 pt-20 pb-16 px-4 sm:px-8">
        <div className="max-w-3xl mx-auto animate-in slide-in-from-bottom-4 fade-in duration-700">
          <h1 className="text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter mb-4">
            Data We Collect
          </h1>
          <p className="text-gray-500 font-medium leading-relaxed">
            Effective Date: December 8, 2026 <br />
            We believe in complete transparency. Here is exactly what data we collect, why we need it, and how we protect your academic work.
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-3xl mx-auto px-4 sm:px-8 mt-12 space-y-12 animate-in fade-in duration-700 delay-100">
        
        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">1. Information You Provide to Us</h2>
          <ul className="list-disc pl-5 space-y-3 text-gray-600 leading-relaxed">
            <li><strong className="text-gray-800">Account Information:</strong> Firebase Authentication processes your email or Google sign-in details. If you request phone verification, your phone number is sent to MarzSMS to deliver the one-time code and is stored as a verified account identifier to prevent duplicate trial-credit claims.</li>
            <li><strong className="text-gray-800">Research Data:</strong> Topics, drafts, editor content, feedback, uploaded research documents, and questionnaire responses are stored in Firebase Firestore or Storage so you can use and revisit the related features. Public questionnaire links expose the instrument to respondents; their submitted answers are available to the instrument owner.</li>
            <li><strong className="text-gray-800">Payments and usage:</strong> A mobile-money phone number and payment reference are sent to MarzPay when you initiate a purchase. We store payment status, purchased credits, and Gemini model/token usage records needed to provide the service and reconcile billing.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">2. How We Use Your Data</h2>
          <ul className="list-disc pl-5 space-y-3 text-gray-600 leading-relaxed">
            <li>To provide, maintain, and improve the Etomu workspace.</li>
            <li>To send relevant text or documents to Google Gemini for the AI-assisted generation, extraction, analysis, or rewriting feature you request. Usage records contain model and token counts; cost estimates are recorded when the model rate is configured.</li>
            <li>To sync your progress across devices using Firebase&apos;s secure database infrastructure.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">3. Third-Party AI Processing</h2>
          <p className="text-gray-600 leading-relaxed">
            Firebase Authentication, Firestore, and Storage provide account and data services. Relevant text or documents are sent to Google Gemini when you request an AI feature. MarzSMS receives your phone number and verification message for OTP delivery. MarzPay receives the phone number, amount, and reference required to process a Mobile Money payment. Each provider processes the information it receives under its own terms and privacy practices.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-200 pb-2">4. Data Security</h2>
          <p className="text-gray-600 leading-relaxed">
            Firestore rules restrict client access to owned accounts and projects, and protected server routes verify authentication and ownership before processing project operations. Payment, credit, phone-claim, and usage-ledger records are server-managed. No online service can guarantee absolute security; do not upload sensitive information unless you have permission to share it with the providers needed for the feature.
          </p>
        </section>

        <section className="bg-blue-50 p-6 rounded-2xl border border-blue-100 mt-8">
          <h3 className="font-bold text-blue-900 mb-2">Have questions about your data?</h3>
          <p className="text-sm text-blue-800">
            If you wish to delete your account or have your research data permanently removed from our servers, please contact our support team. Expiring OTP rate-limit records are scheduled for deletion through Firestore TTL; cleanup may take up to 24 hours after expiry.
          </p>
        </section>

      </div>
    </main>
  );
}
