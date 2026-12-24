import Link from "next/link";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "How to Use Etomu | Step-by-Step Guide",
  description: "Learn how to use the Etomu research workspace, review AI-assisted drafts, and export research documents.",
};

export default function HowToPage() {
  const steps = [
    {
      number: "01",
      title: "Sign In and Create a Workspace",
      description: "Sign in with email and password or Google, then enter your approved research topic and course. Upload your university's research manual to configure the workspace. Phone verification grants 150 trial credits once per verified phone number; trial credits expire after 14 days.",
      color: "text-[#4285F4]",
      bgColor: "bg-blue-50"
    },
    {
      number: "02",
      title: "Sequential Drafting & Edits",
      description: "Generate sections in the order shown by the workspace. Review each draft and submit supervisor feedback from the previewer when revisions are needed. The workspace quotes and confirms paid AI operations before use; failed operations release their reserved credits.",
      color: "text-[#EA4335]",
      bgColor: "bg-red-50"
    },
    {
      number: "03",
      title: "Export: Watermarked or Clean",
      description: "Preview and save your work at no cost. Watermarked draft exports are free for a section or complete document, even at zero credits. Clean DOCX exports use credits: 5 for a section or 15 for the complete document. Credit packages are one-time UGX purchases through Etomu Pay Mobile Money; Etomu has no recurring subscription.",
      color: "text-[#9333EA]",
      bgColor: "bg-purple-50"
    },
    {
      number: "04",
      title: "Review Your Research",
      description: "Check generated material and citations against your sources, supervisor guidance, and institution's academic-integrity requirements. AI output is a draft and does not guarantee grades, approval, or detector scores.",
      color: "text-[#FBBC05]",
      bgColor: "bg-yellow-50"
    },
    {
      number: "05",
      title: "Digitize Fieldwork (Data Collector)",
      description: "Sign in, create a questionnaire, share its public collection link, and review submitted responses in the dashboard. Verify that you have permission to collect and process participant data.",
      color: "text-[#34A853]",
      bgColor: "bg-green-50"
    }
  ];

  return (
    <main className="min-h-screen bg-gray-50 pb-20 font-sans">

      {/* Header */}
      <div className="bg-white border-b border-gray-200 pt-20 pb-16 px-4 sm:px-8 text-center">
        <h1 className="text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter mb-4">
          How Etomu Works
        </h1>
        <p className="text-gray-500 font-medium max-w-lg mx-auto leading-relaxed">
          From your approved topic to a structured research draft in five steps.
        </p>
      </div>

      {/* Timeline Steps */}
      <div className="max-w-3xl mx-auto px-4 sm:px-8 mt-16">
        <div className="space-y-8">
          {steps.map((step, index) => (
            <div key={index} className="bg-white p-6 sm:p-8 border border-gray-200 rounded-3xl shadow-sm flex flex-col sm:flex-row gap-6 items-start animate-in slide-in-from-bottom-4 fade-in duration-500" style={{ animationDelay: `${index * 100}ms` }}>

              <div className={`shrink-0 w-16 h-16 rounded-2xl ${step.bgColor} ${step.color} flex items-center justify-center font-black text-2xl tracking-tighter`}>
                {step.number}
              </div>

              <div>
                <h3 className="text-xl font-bold text-gray-900 mb-2">{step.title}</h3>
                <p className="text-gray-600 leading-relaxed text-sm sm:text-base">
                  {step.description}
                </p>
              </div>

            </div>
          ))}
        </div>

        {/* CTA */}
        <div className="mt-16 text-center bg-black rounded-3xl p-10 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-4 tracking-tight">Start a research workspace</h2>
          <Link href="/workspace" className="inline-block bg-white text-black font-bold py-4 px-8 rounded-xl uppercase tracking-widest text-sm hover:bg-gray-100 transition-colors shadow-md">
            Enter The Workspace
          </Link>
        </div>
      </div>
    </main>
  );
}
