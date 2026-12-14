import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { NextResponse } from "next/server";
import { GEMINI_REQUEST_TIMEOUT_MS, getGeminiGenerationConfig } from "@/lib/ai-config";
import { getAdminDb } from "@/lib/firebase-admin";
import { getGeminiUsageLog } from "@/lib/ai-usage";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";
import {
  CREDIT_PACKAGES,
  getCustomHighlightPromptCost,
  getQuickHighlightEditCost,
  getSimilarityAndAiPolishCost,
} from "@/lib/pricing";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
const validActions = ["quick-edit", "similarity-polish", "custom-prompt"] as const;
type HighlightAction = (typeof validActions)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getCost(action: HighlightAction, wordCount: number): number {
  if (action === "quick-edit") return getQuickHighlightEditCost(wordCount);
  if (action === "similarity-polish") return getSimilarityAndAiPolishCost(wordCount);
  return getCustomHighlightPromptCost(wordCount);
}

export async function POST(req: Request) {
  let reservationId: string | null = null;
  let settled = false;
  let userId: string | null = null;

  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const idempotencyKey = req.headers.get("Idempotency-Key");
    if (!idempotencyKey) {
      return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "The highlight request must contain valid JSON." }, { status: 400 });
    }
    if (!isRecord(body)) {
      return NextResponse.json({ error: "A valid highlight request is required." }, { status: 400 });
    }

    const { projectId, sectionKey, selectedText, action, expectedCredits, prompt } = body;
    if (
      typeof projectId !== "string" ||
      !projectId.trim() ||
      projectId.length > 128 ||
      projectId.includes("/") ||
      typeof sectionKey !== "string" ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(sectionKey) ||
      typeof selectedText !== "string" ||
      !selectedText.trim() ||
      selectedText.length > 5_000 ||
      typeof action !== "string" ||
      !validActions.includes(action as HighlightAction) ||
      !Number.isSafeInteger(expectedCredits) ||
      (action === "custom-prompt" &&
        (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1_000)) ||
      (action !== "custom-prompt" && prompt !== undefined)
    ) {
      return NextResponse.json({ error: "The highlight selection or action is invalid." }, { status: 400 });
    }

    const wordCount = selectedText.trim().split(/\s+/).length;
    if (wordCount > 500) {
      return NextResponse.json({ error: "Selections are limited to 500 words." }, { status: 400 });
    }
    const highlightAction = action as HighlightAction;
    const requiredCredits = getCost(highlightAction, wordCount);
    if (expectedCredits !== requiredCredits) {
      return NextResponse.json(
        { code: "QUOTE_STALE", error: "The selection cost changed. Request a new quote before continuing." },
        { status: 409 }
      );
    }

    const projectRef = getAdminDb().collection("projects").doc(projectId);
    const projectSnapshot = await projectRef.get();
    if (!projectSnapshot.exists) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const project = projectSnapshot.data()!;
    if (project.userId !== userId && project.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }
    if (typeof project.content?.[sectionKey] !== "string" || !project.content[sectionKey].trim()) {
      return NextResponse.json({ error: "The selected section is not saved in this project." }, { status: 400 });
    }

    const reservation = await reserveCredits({
      userId,
      amount: requiredCredits,
      operation: `highlight-edit:${highlightAction}:${sectionKey}`,
      idempotencyKey,
    });
    reservationId = reservation.reservationId;
    if (!reservation.isNew) {
      if (reservation.status === "settled" && reservation.result) {
        settled = true;
        return NextResponse.json({
          ...(reservation.result as { replacement: string }),
          creditBalance: (await getCreditBalance(userId)).creditBalance,
        });
      }
      return NextResponse.json(
        { error: "This operation is already in progress. Retry with the same idempotency key." },
        { status: 409 }
      );
    }

    const instruction = highlightAction === "quick-edit"
      ? "Improve grammar, clarity, and academic tone while preserving meaning."
      : highlightAction === "similarity-polish"
        ? "Improve originality of expression and academic clarity. Do not help conceal copied work or evade plagiarism detection."
        : `Follow this user's editing instruction: ${prompt}`;
    const modelName = "gemini-2.5-flash";
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig: getGeminiGenerationConfig(modelName, { maxOutputTokens: 2_048 }),
    });
    const result = await model.generateContent(
      `You are an academic writing assistant. ${instruction}

Preserve the selected text's factual meaning and all citations. Do not invent facts or sources. Return only the revised replacement text, with no explanation.

Selected text:
<selected_text>
${selectedText}
</selected_text>`,
      { timeout: GEMINI_REQUEST_TIMEOUT_MS }
    );
    const replacement = result.response.text().trim().replace(/^```(?:text|markdown)?\s*/i, "").replace(/```$/i, "").trim();
    if (!replacement || replacement.length > 10_000) {
      throw new Error("The AI did not return a valid replacement.");
    }

    const aiUsage = getGeminiUsageLog(modelName, result.response.usageMetadata);
    const responsePayload = {
      replacement,
      creditsCharged: aiUsage.creditsCharged,
    };
    await settleCredits(
      userId,
      reservationId,
      responsePayload,
      undefined,
      aiUsage
    );
    settled = true;
    return NextResponse.json({
      ...responsePayload,
      creditBalance: (await getCreditBalance(userId)).creditBalance,
    });
  } catch (error) {
    console.error("Highlight edit failed:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release highlight-edit credits:", releaseError);
      }
    }
    if (error instanceof CreditLedgerError) {
      const status = error.code === "INSUFFICIENT_CREDITS" ? 402
        : error.code === "TERMS_REQUIRED" ? 403
        : error.code === "IDEMPOTENCY_CONFLICT" || error.code === "RESERVATION_CLOSED" ? 409
          : 400;
      return NextResponse.json({
        code: error.code,
        error: error.message,
        ...(error.code === "INSUFFICIENT_CREDITS" && { packages: CREDIT_PACKAGES }),
        ...error.details,
      }, { status });
    }
    if (error instanceof GoogleGenerativeAIAbortError) {
      return NextResponse.json(
        { code: "AI_TIMEOUT", error: "The highlight edit timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }
    return NextResponse.json({ error: "Unable to generate a highlight suggestion." }, { status: 500 });
  }
}
