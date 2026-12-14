import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import {
  GEMINI_REQUEST_TIMEOUT_MS,
  getGeminiGenerationConfig,
  getGeminiThinkingBudget,
} from "@/lib/ai-config";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getGeminiCreditsForTokenCounts, getGeminiUsageLog } from "@/lib/ai-usage";
import { getFormattingPrompt } from "@/lib/guidelines-profile";
import { CREDIT_PACKAGES } from "@/lib/pricing";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";

// Upgraded to the maximum quality Pro model for production!
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
export async function POST(req: Request) {
  let reservationId: string | null = null;
  let settled = false;
  let userId: string | null = null;
  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "A valid project ID and section key are required." }, { status: 400 });
    }
    const { projectId, chapterKey } = body;

    if (
      typeof projectId !== "string" ||
      !projectId.trim() ||
      projectId.includes("/") ||
      typeof chapterKey !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(chapterKey)
    ) {
      return NextResponse.json({ error: "A valid project ID and section key are required." }, { status: 400 });
    }

    userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const idempotencyKey = req.headers.get("Idempotency-Key");
    if (!idempotencyKey) {
      return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
    }

    const db = getAdminDb();
    const projectRef = db.collection("projects").doc(projectId);
    const projectSnap = await projectRef.get();

    if (!projectSnap.exists) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    const projectData = projectSnap.data()!;
    if (projectData.userId !== userId && projectData.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }

    const { topic, course, faculty, content, guidelines, guidelinesProfile } = projectData;

    // 2. Extract Dynamic Structure & Formatting
    const profileStructure = Array.isArray(guidelinesProfile?.sections)
      ? guidelinesProfile.sections.map((section: {
          id: string;
          title: string;
          targetWordCount?: number | { min?: number; max?: number };
          requiredSubheadings?: string[];
          instructions?: string;
          rubric?: string[];
        }) => ({
          key: section.id,
          label: section.title,
          targetWordCount: section.targetWordCount,
          requiredSubheadings: section.requiredSubheadings,
          instructions: section.instructions,
          rubric: section.rubric,
        }))
      : null;
    const structure = profileStructure?.length
      ? profileStructure
      : guidelines?.isCustomized && Array.isArray(guidelines.structure)
        ? guidelines.structure
        : [];
    if (structure.length === 0) {
      return NextResponse.json(
        { error: "Upload university guidelines before generating a section." },
        { status: 409 }
      );
    }
    const formattingRules =
      guidelinesProfile?.formattingRules
        ? getFormattingPrompt(guidelinesProfile.formattingRules)
        : guidelines?.formattingRules || "";

    // Find where we currently are in the document
    const currentIndex = structure.findIndex((c: { key: string }) => c.key === chapterKey);
    if (currentIndex < 0) {
      return NextResponse.json({ error: "The requested section is not in this project's structure." }, { status: 400 });
    }
    const section = structure[currentIndex];
    const chapterLabel = section.label;
    const rawTargetWordCount =
      section.targetWordCount?.max ??
      section.targetWordCount?.min ??
      section.targetWords?.max ??
      section.targetWords?.min ??
      section.targetWords;
    const parsedTargetWordCount = Number(rawTargetWordCount);
    const targetWordCount =
      Number.isSafeInteger(parsedTargetWordCount) && parsedTargetWordCount > 0
        ? parsedTargetWordCount
        : null;
    if (targetWordCount !== null && targetWordCount > 4_000) {
      return NextResponse.json(
        { error: "Section generation is limited to 4,000 target words." },
        { status: 400 }
      );
    }
    const sectionRequirements = [
      `Exact section title: ${chapterLabel}`,
      ...(targetWordCount === null
        ? ["No institutional word-count target is specified; use appropriate academic depth."]
        : [`Target word count: ${targetWordCount}`]),
      ...(section.requiredSubheadings?.length
        ? [`Required subheadings, in order: ${section.requiredSubheadings.join("; ")}`]
        : []),
      ...(section.instructions ? [`Section instructions: ${section.instructions}`] : []),
      ...(section.rubric?.length ? [`Assessment requirements: ${section.rubric.join("; ")}`] : []),
      ...(guidelinesProfile?.citationStyle ? [`Citation style: ${guidelinesProfile.citationStyle}`] : []),
      ...(guidelinesProfile?.complianceRules?.length
        ? [`Institutional compliance requirements: ${guidelinesProfile.complianceRules.join("; ")}`]
        : []),
    ].join("\n");
    // 3. Build the DYNAMIC Context Memory Layer
    let memoryContext = `
      University Faculty: ${faculty || "General"}
      Course: ${course || "General"}
      Research Topic: ${topic}
    `;

    // Automatically inject ALL prior generated chapters in sequential order
    if (currentIndex > 1) { 
      memoryContext += `\n\n--- PREVIOUSLY GENERATED CONTENT FOR CONTEXT ---\n`;
      for (let i = 1; i < currentIndex; i++) {
        const prevKey = structure[i].key;
        if (content && content[prevKey]) {
          memoryContext += `\n[${structure[i].label}]:\n${content[prevKey]}\n`;
        }
      }
    }

    // 4. The Master Unified Prompt (Strict Academic Paragraph & Table Guardrails Added)
    const prompt = `
      You are an expert academic research writer drafting a final-year university project.
      
      Project Memory Context:
      ${memoryContext}

      Institutional requirements for this section:
      ${sectionRequirements}

      Your explicit task: Write content only for the section named "${chapterLabel}".
      
      CRITICAL RULES - YOU MUST OBEY THESE STRICTLY:
      1. FORMAL TITLE: Start with the exact section title above; do not rename it or invent a chapter number.
      2. REQUIRED SUBHEADINGS: Include all listed subheadings in the specified order. Do not add a required heading that is not listed.
      3. ACADEMIC NUMBERING: Follow numbering required by the institution; otherwise use a consistent structure appropriate to this section.
      4. NO BULLET POINTS: Do not use bullet points or dashed lists under any circumstances. Present information in standard academic paragraphs. If a sequential list is strictly required, use formal numbering (1., 2., 3.).
      5. TABLES ALLOWED: When presenting structured data (such as sample size distributions, target populations, or data analysis results), you MUST use standard Markdown Tables (using | and -). Do not write tables as plain text paragraphs.
      6. CONCEPTUAL FRAMEWORKS & DIAGRAMS: You cannot draw visual diagrams. If a conceptual framework or diagram is required, write a detailed theoretical description paragraph explaining the variables and their relationships, followed immediately by this exact placeholder on a new line: [INSERT CONCEPTUAL FRAMEWORK DIAGRAM HERE].
      7. NO EXCESSIVE BOLDING: Use bolding sparingly. Do not bold entire paragraphs. Use it only for main headings.
      8. SINGLE ISOLATED SECTION: If the requested section is "Declaration", write ONLY the Declaration body. Do not group multiple preliminary pages together. 
      9. CLEAN PARAGRAPHING: Do NOT output HTML tags (<p>, <br>, <b>, <span>). Use standard double line breaks for paragraphs. 
      10. NO CONVERSATIONAL FILLER: Do not write introductory phrases like "Here is the content for your research". The very first word you output must be the Chapter Title.
      11. ACADEMIC TONE: Ensure the tone is formal and rigorous. For body chapters, cite theoretical literature where appropriate. 
      12. FORMATTING: Apply the university formatting rules provided: ${formattingRules}
      13. PLACEHOLDERS: Use standard brackets like [Student Name] or [University Name] where specific personal data is missing.
    `;

    // 5. Generate the Chapter
    const modelName = "gemini-2.5-pro";
    const maxOutputTokens = targetWordCount === null
      ? 4_096
      : Math.min(8_192, Math.ceil(targetWordCount * 1.6) + 500);
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig: getGeminiGenerationConfig(modelName, {
        maxOutputTokens,
      }),
    });
    let promptTokens: number;
    try {
      const tokenCount = await model.countTokens(prompt, { timeout: GEMINI_REQUEST_TIMEOUT_MS });
      if (!Number.isSafeInteger(tokenCount.totalTokens) || tokenCount.totalTokens < 1) {
        throw new Error("Gemini returned an invalid prompt token count.");
      }
      promptTokens = tokenCount.totalTokens;
    } catch (error) {
      console.error("Chapter token preflight failed:", error);
      return NextResponse.json(
        {
          code: "TOKEN_PREFLIGHT_FAILED",
          error: "We couldn't calculate the draft's token budget. No credits were charged; please try again.",
        },
        { status: 503 }
      );
    }
    const requiredCredits = getGeminiCreditsForTokenCounts(
      modelName,
      promptTokens,
      maxOutputTokens,
      getGeminiThinkingBudget(modelName),
    );
    const reservation = await reserveCredits({
      userId,
      amount: requiredCredits,
      operation: `generate-section:${chapterKey}`,
      idempotencyKey,
    });
    reservationId = reservation.reservationId;
    if (!reservation.isNew) {
      if (reservation.status === "settled" && reservation.result) {
        settled = true;
        return NextResponse.json({
          ...(reservation.result as { chapterContent: string }),
          creditBalance: (await getCreditBalance(userId)).creditBalance,
        });
      }
      return NextResponse.json(
        { error: "This operation is already in progress. Retry with the same idempotency key." },
        { status: 409 }
      );
    }

    const result = await model.generateContent(prompt, { timeout: GEMINI_REQUEST_TIMEOUT_MS });
    let generatedText = result.response.text().trim();

    // 6. Safety Cleanup: Strip out conversational intro phrases
    generatedText = generatedText.replace(/```(md|markdown|html)?/gi, "").replace(/```/g, "").trim();
    generatedText = generatedText.replace(/^(Here is|Sure|Certainly).*?\n/i, "").trim();

    // 🚨 Strict Markdown Cleanup: Removes stray asterisks to enforce clean text, but leaves table pipes (|) intact
    generatedText = generatedText.replace(/\*/g, ""); 

    // 7. Auto-Save back to Firestore & Update Progress
    const aiUsage = getGeminiUsageLog(modelName, result.response.usageMetadata);
    const responsePayload = {
      chapterContent: generatedText,
      creditsCharged: aiUsage.creditsCharged,
    };
    await settleCredits(userId, reservationId, responsePayload, (transaction) => {
      transaction.update(projectRef, {
        [`content.${chapterKey}`]: generatedText,
        progress: FieldValue.increment(5),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }, aiUsage);
    settled = true;
    return NextResponse.json({
      ...responsePayload,
      creditBalance: (await getCreditBalance(userId)).creditBalance,
    }, { status: 200 });

  } catch (error: any) {
    console.error("Error generating chapter:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release chapter-generation credits:", releaseError);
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
        { code: "AI_TIMEOUT", error: "Section generation timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }

    // 🚨 CATCH GEMINI HIGH TRAFFIC / 503 ERRORS
    if (
      error.status === 503 || 
      (error.message && error.message.includes("503")) ||
      (error.message && error.message.includes("high demand"))
    ) {
      return NextResponse.json(
        { 
          code: "HIGH_TRAFFIC", 
          error: "Our System is currently facing high traffic." 
        }, 
        { status: 503 }
      );
    }

    // Default fallback for any other errors
    return NextResponse.json({ error: "Failed to generate chapter" }, { status: 500 });
  }
}
