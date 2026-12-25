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
    default: "Etomu Research | Plan, write, and format your research.",
    template: "%s | Etomu Research",
  },
  description: "Plan your research, draft and edit chapters around university guidelines, collect questionnaire responses, and export your work as a Word document.",
  applicationName: "Etomu Research",
  keywords: ["Research AI", "Uganda University", "Academic Writing", "Dissertation AI", "Data Collection", "Etomu"],
  authors: [{ name: "Etomu Team" }],
  creator: "Etomu",
  openGraph: {
    title: "Etomu Research | Plan, write, and format your research.",
    description: "Plan your research, draft and edit chapters around university guidelines, collect questionnaire responses, and export your work as a Word document.",
    url: "https://research.etomu.com",
    siteName: "Etomu Research",
    type: "website",
    locale: "en_UG",
    images: [
      {
        url: "/og-image.png", // Ensure you add this 1200x630 image to your public folder!
        width: 1200,
        height: 630,
        alt: "Etomu Research Dashboard Preview",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Etomu Research | Plan, write, and format your research.",
    description: "Plan your research, draft and edit chapters around university guidelines, collect questionnaire responses, and export your work as a Word document.",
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
