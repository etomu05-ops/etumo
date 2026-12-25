import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { NextResponse } from "next/server";
import { GEMINI_REQUEST_TIMEOUT_MS, getGeminiGenerationConfig } from "@/lib/ai-config";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";

export const dynamic = "force-dynamic";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 25;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const existing = rateBuckets.get(clientKey);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (existing.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }
  existing.count += 1;
  return true;
}

const packageSummary = Object.values(CREDIT_PACKAGES)
  .map((pkg) => `${pkg.name}: ${pkg.credits.toLocaleString()} credits for ${pkg.priceUgx.toLocaleString("en-UG")} UGX`)
  .join("; ");

const SYSTEM_INSTRUCTIONS = `You are Etomu Assistant, a friendly, concise, and accurate helper for Etomu Research (https://research.etomu.com).
Answer any question about Etomu clearly in plain, helpful language. Never invent features, prices, or guarantees.

Verified Etomu facts:
- What Etomu does: Helps university students and researchers plan research topics, upload university guidelines to create the exact chapter structure, draft and edit chapters in order, review source PDFs/DOCX documents, run originality/similarity revision tools, collect questionnaire responses, and export formatted Microsoft Word (.docx) documents.
- Workspace & Full Document Studio: Preview and save your work at no cost. The Full Document Studio displays your entire document as clean A4 pages with collapsible Microsoft Word-style tabs (Formatting, Tools, AI Tools), manual save (zero autosave layout shifts), and scroll-to-section Document Outline.
- AI Highlight Tools (inside the editor, up to 500 words per selection): Rewrite (${OPERATION_TARIFFS.quickHighlightEdit} credits), Paraphrase (${OPERATION_TARIFFS.similarityAndAiPolish} credits), Humanize / Formalize / Simplify / Expand / Shorten / Fix Grammar / Custom Request (${OPERATION_TARIFFS.customHighlightPrompt} credits).
- Project AI Chat (inside /workspace): Credit-billed research assistant that understands your project, explains methodology choices, asks follow-up questions, and proposes editable document changes you can apply with one click.
- Credit pricing (one-time UGX purchases via Etomu Pay Mobile Money — MTN or Airtel Money, no recurring subscriptions): ${packageSummary}.
- Other typical tariffs: Guideline parse ${OPERATION_TARIFFS.guidelineParse} credits; Section generation 8 / 15 / 25 credits depending on target word count; Supervisor revision ${OPERATION_TARIFFS.supervisorRevisionPerSection} credits per section; Clean single-section DOCX export ${OPERATION_TARIFFS.cleanSingleSectionExport} credits; Clean full-document DOCX export ${OPERATION_TARIFFS.cleanFullDocumentExport} credits; Watermarked draft DOCX exports are FREE (0 credits), even at zero balance.
- Payment & disclosures: Checkout uses Etomu Pay Mobile Money; the underlying collection processor MarzPay is disclosed in the Terms (/terms), Privacy Policy (/privacy), and Refunds Policy (/refunds).
- Academic integrity: Etomu produces drafts for review. Always verify facts, citations, and institutional rules. Etomu does not guarantee grades, supervisor approval, or detector scores.
- Refunds: Failed AI operations automatically release reserved credits. Contact support with the payment reference for duplicate charges or technical failures (see /refunds).
- Useful pages: /workspace (project workspace), /how-to (guide), /originality (Originality Center), /data-collector (questionnaire & data analysis), /terms, /privacy, /refunds.

Keep responses concise (typically 2–6 sentences or a short bullet list) and actionable. If the user asks about editing their specific research project, point them to open their project in /workspace and use the Project AI button.`;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export async function POST(req: Request) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "anonymous";
    if (!checkRateLimit(ip)) {
      return NextResponse.json(
        { error: "Too many messages right now. Please wait a few minutes and try again." },
        { status: 429 }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const rawMessages =
      typeof body === "object" && body !== null && "messages" in body
        ? (body as { messages?: unknown }).messages
        : null;
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      return NextResponse.json({ error: "Provide at least one message." }, { status: 400 });
    }

    const messages: ChatMessage[] = rawMessages
      .slice(-12)
      .filter(
        (m): m is ChatMessage =>
          typeof m === "object" &&
          m !== null &&
          ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant") &&
          typeof (m as ChatMessage).content === "string" &&
          (m as ChatMessage).content.trim().length > 0
      )
      .map((m) => ({
        role: m.role,
        content: m.content.trim().slice(0, 1_500),
      }));

    if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
      return NextResponse.json({ error: "The latest message must be from the user." }, { status: 400 });
    }

    const conversationText = messages
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
      .join("\n\n");

    const modelName = "gemini-2.5-flash";
    const model = genAI.getGenerativeModel({
      model: modelName,
      systemInstruction: SYSTEM_INSTRUCTIONS,
      generationConfig: getGeminiGenerationConfig(modelName, {
        maxOutputTokens: 700,
        temperature: 0.4,
      }),
    });

    const result = await model.generateContent(conversationText, {
      timeout: GEMINI_REQUEST_TIMEOUT_MS,
    });
    const reply = result.response.text().trim();
    if (!reply) {
      throw new Error("Empty assistant reply.");
    }

    return NextResponse.json({ reply });
  } catch (error) {
    console.error("Etomu help chat failed:", error);
    if (error instanceof GoogleGenerativeAIAbortError) {
      return NextResponse.json(
        { error: "The assistant took too long to respond. Please try again." },
        { status: 504 }
      );
    }
    return NextResponse.json(
      { error: "Unable to answer right now. Please try again in a moment." },
      { status: 500 }
    );
  }
}
