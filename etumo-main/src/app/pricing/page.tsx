import Link from "next/link";
import { Metadata } from "next";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";

export const metadata: Metadata = {
  title: "Pricing | Etomu",
  description: "See Etomu's credit tariffs, credit package prices, and free watermarked export options.",
};

const operationPrices = [
  { name: "Guideline parsing", price: OPERATION_TARIFFS.guidelineParse },
  { name: "Short section generation (under 800 words)", price: 8 },
  { name: "Standard section generation (800–2,000 words)", price: 15 },
  { name: "Long section generation (2,001–4,000 words)", price: 25 },
  { name: "Supervisor revision (per section)", price: OPERATION_TARIFFS.supervisorRevisionPerSection },
  { name: "Clean single-section DOCX export", price: OPERATION_TARIFFS.cleanSingleSectionExport },
  { name: "Clean complete-document DOCX export", price: OPERATION_TARIFFS.cleanFullDocumentExport },
  { name: "Watermarked draft export", price: OPERATION_TARIFFS.watermarkedDraftExport },
];

export default function PricingPage() {
  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans text-gray-900">
      <header className="border-b border-gray-200 bg-white px-4 py-20 text-center sm:px-8">
        <div className="mx-auto max-w-3xl">
          <span className="mb-6 inline-block rounded-full border border-blue-100 bg-blue-50 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-blue-700">
            Pay as you go
          </span>
          <h1 className="mb-5 text-4xl font-black tracking-tight sm:text-6xl">
            Clear credit pricing
          </h1>
          <p className="mx-auto max-w-2xl leading-relaxed text-gray-600">
            Review your cost before each credit-based AI operation or clean export. Creating an account,
            viewing saved work, and watermarked draft exports remain free. There is no recurring subscription.
          </p>
        </div>
      </header>

      <div className="mx-auto mt-12 max-w-5xl space-y-12 px-4 sm:px-8">
        <section className="rounded-2xl border border-blue-200 bg-blue-50 p-5 text-sm leading-relaxed text-blue-900">
          Credit packages are purchased through authenticated MarzPay checkout in the research workspace.
          Credits are added only after the provider confirms a successful payment.
        </section>

        <section>
          <h2 className="mb-2 text-2xl font-black">Credit packages</h2>
          <p className="mb-6 text-sm text-gray-600">
            One-time UGX packages. Account credits are not cash or transferable.
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Object.values(CREDIT_PACKAGES).map((bundle) => (
              <article key={bundle.name} className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                <h3 className="text-sm font-bold uppercase tracking-wider text-gray-500">{bundle.name}</h3>
                <p className="mt-3 text-3xl font-black">{bundle.credits.toLocaleString()}</p>
                <p className="text-sm text-gray-500">credits</p>
                <p className="mt-4 border-t border-gray-100 pt-4 font-bold">
                  UGX {bundle.priceUgx.toLocaleString()}
                </p>
              </article>
            ))}
          </div>
        </section>

        <section>
          <h2 className="mb-2 text-2xl font-black">Operation tariffs</h2>
          <p className="mb-6 text-sm text-gray-600">The workspace shows the applicable cost and balance before confirmation.</p>
          <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="px-5 py-4">Operation</th>
                  <th className="px-5 py-4 text-right">Credits</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {operationPrices.map((item) => (
                  <tr key={item.name}>
                    <td className="px-5 py-4">{item.name}</td>
                    <td className="px-5 py-4 text-right font-bold">
                      {item.price === 0 ? "Free" : item.price}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-gray-500">
            Section generation is limited to 4,000 target words. Trial or promotional credits may expire as
            disclosed. Purchased credits will not routinely expire.
          </p>
        </section>

        <section className="rounded-2xl bg-white p-6 shadow-sm">
          <h2 className="text-xl font-black">Your research stays accessible</h2>
          <p className="mt-2 text-sm leading-relaxed text-gray-600">
            Running out of credits does not remove your account or saved work. You can continue to view
            drafts and download watermarked copies for free.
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
