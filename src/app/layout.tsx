import type { Metadata, Viewport } from "next";
import "./globals.css"; 
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import EtomuHelpWidget from "@/components/EtomuHelpWidget";

// Preserving your dynamic export
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export const metadata: Metadata = {
  metadataBase: new URL("https://research.etomu.com"),
  title: {
    default: "Etomu Research | Claim 150 Free Credits — Write, Format & Review Your Research",
    template: "%s | Etomu Research",
  },
  description:
    "Claim 150 free credits on Etomu Research. Upload university guidelines, draft and format chapters in a full document editor, scan Turnitin reports in the Originality Center, collect questionnaire responses, and export clean Word (.docx) files.",
  applicationName: "Etomu Research",
  alternates: {
    canonical: "https://research.etomu.com",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
  keywords: [
    "Etomu Research",
    "Etomu",
    "Uganda University Research",
    "Dissertation Writing AI",
    "Turnitin Report Review",
    "Originality Center",
    "Academic Writing Uganda",
    "Data Collector Questionnaire",
    "University Guidelines Formatting",
  ],
  authors: [{ name: "Etomu Team" }],
  creator: "Etomu",
  openGraph: {
    title: "Etomu Research | Claim 150 Free Credits for Academic Writing & Formatting",
    description:
      "Plan your research, draft and format chapters around your university guidelines, review Turnitin reports, collect field data, and export clean DOCX files.",
    url: "https://research.etomu.com",
    siteName: "Etomu Research",
    type: "website",
    locale: "en_UG",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Etomu Research Workspace Preview",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Etomu Research | Claim 150 Free Credits",
    description:
      "Draft and format chapters around university guidelines, review Turnitin reports, collect questionnaire responses, and export clean Word documents.",
    images: ["/og-image.png"],
  },
  icons: {
  icon: [
    { url: "/favicon-48x48.png", sizes: "48x48", type: "image/png" },
    { url: "/favicon.png", sizes: "192x192", type: "image/png" },
    { url: "/icon-512x512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: "/apple-touch-icon.png",
},
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-white text-gray-900 antialiased flex flex-col min-h-screen">
        <Header />

        {/* Updated main wrapper: flex-grow pushes the footer down, 
            and flex flex-col allows child pages to use flex-1 to stretch their backgrounds */}
        <main className="flex-grow flex flex-col w-full">
          {children}
        </main>

        <Footer />
        <EtomuHelpWidget />
      </body>
    </html>
  );
}
