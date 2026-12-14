import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { createHash } from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { GEMINI_REQUEST_TIMEOUT_MS, getGeminiGenerationConfig } from "@/lib/ai-config";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getGeminiUsageLog } from "@/lib/ai-usage";
import { getFormattingPrompt } from "@/lib/guidelines-profile";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";
import { plainTextToEditorDocument } from "@/lib/editor-content";

// Initialize AI without binding a specific model globally
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Utility to pause execution for backoff
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// --- THE RESILIENCY ENGINE (MULTIMODAL SUPPORT) ---
async function applyCorrectionsWithResiliency(promptParts: any[], maxOutputTokens: number) {
  // The Corrected Etomu Cascade
const cascade = [
  "gemini-2.5-pro",
  "gemini-2.5-flash"
];

  const MAX_RETRIES_PER_MODEL = 2; 

  for (let i = 0; i < cascade.length; i++) {
    const currentModelName = cascade[i];
    const model = genAI.getGenerativeModel({
      model: currentModelName,
      generationConfig: getGeminiGenerationConfig(currentModelName, { maxOutputTokens }),
    });

    for (let attempt = 1; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        console.log(`[Corrections - Attempt ${attempt}] Sending request to ${currentModelName}...`);
        // generateContent accepts the array of text/image parts directly
        return {
          result: await model.generateContent(promptParts, { timeout: GEMINI_REQUEST_TIMEOUT_MS }),
          model: currentModelName,
        };
      } catch (error: any) {
        if (error instanceof GoogleGenerativeAIAbortError) throw error;
        // Detect 503 Service Unavailable or High Demand errors
        const isTrafficError = 
          error.status === 503 || 
          error.message?.includes("503") || 
          error.message?.includes("high demand");
        
        if (isTrafficError) {
          if (attempt < MAX_RETRIES_PER_MODEL) {
            const delay = 1000 * attempt; 
            console.warn(`Traffic spike on ${currentModelName}. Retrying in ${delay}ms...`);
            await sleep(delay);
          } else {
            console.warn(`Exhausted retries for ${currentModelName}. Cascading to next model.`);
            break; // Move to the next model in the cascade array
          }
        } else {
          // If it's a 400 Bad Request, API key issue, or file format issue, throw immediately
          throw error; 
        }
      }
    }
  }
  
  throw new Error("ALL_MODELS_EXHAUSTED");
}

export async function POST(req: Request) {
  let reservationId: string | null = null;
  let settled = false;
  let userId: string | null = null;
  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const idempotencyKey = req.headers.get("Idempotency-Key");
    if (!idempotencyKey) {
      return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
    }

    const formData = await req.formData();
    const projectIdValue = formData.get("projectId");
    const chapterKeyValue = formData.get("chapterKey");
    const feedbackTextValue = formData.get("feedbackText");
    const imageValue = formData.get("image");
    const expectedCreditsValue = formData.get("expectedCredits");

    if (
      typeof projectIdValue !== "string" ||
      !projectIdValue.trim() ||
      projectIdValue.includes("/") ||
      typeof chapterKeyValue !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(chapterKeyValue) ||
      typeof expectedCreditsValue !== "string" ||
      !/^\d+$/.test(expectedCreditsValue)
    ) {
      return NextResponse.json({ error: "A valid project ID and section key are required." }, { status: 400 });
    }
    if (feedbackTextValue !== null && typeof feedbackTextValue !== "string") {
      return NextResponse.json({ error: "Supervisor feedback must be plain text." }, { status: 400 });
    }
    if (imageValue !== null && !(imageValue instanceof File)) {
      return NextResponse.json({ error: "The image attachment is invalid." }, { status: 400 });
    }

    const projectId = projectIdValue;
    const chapterKey = chapterKeyValue;
    const expectedCredits = Number(expectedCreditsValue);
    const feedbackText = typeof feedbackTextValue === "string" ? feedbackTextValue : "";
    const imageFile = imageValue instanceof File ? imageValue : null;

    if (!feedbackText.trim() && !imageFile) {
      return NextResponse.json({ error: "Provide supervisor feedback or an image." }, { status: 400 });
    }
    if (imageFile && (!["image/png", "image/jpeg", "image/webp"].includes(imageFile.type) || imageFile.size > 10 * 1024 * 1024)) {
      return NextResponse.json({ error: "Upload a PNG, JPEG, or WebP image up to 10 MB." }, { status: 400 });
    }

    const db = getAdminDb();
    const projectRef = db.collection("projects").doc(projectId);
    const projectSnap = await projectRef.get();

    if (!projectSnap.exists) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const projectData = projectSnap.data()!;
    if (projectData.userId !== userId && projectData.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }

    const currentChapterContent = projectData.content?.[chapterKey];
    if (typeof currentChapterContent !== "string" || !currentChapterContent.trim()) {
      return NextResponse.json({ error: "No chapter content exists to correct." }, { status: 400 });
    }
    const profileSection = Array.isArray(projectData.guidelinesProfile?.sections)
      ? projectData.guidelinesProfile.sections.find((section: { id?: unknown }) => section.id === chapterKey)
      : undefined;
    const legacySection = Array.isArray(projectData.guidelines?.structure)
      ? projectData.guidelines.structure.find((section: { key?: unknown }) => section.key === chapterKey)
      : undefined;
    const sectionRequirements = [
      profileSection?.title && `Required section title: ${profileSection.title}`,
      legacySection?.label && `Required section title: ${legacySection.label}`,
      projectData.guidelinesProfile?.formattingRules &&
        `Formatting requirements: ${getFormattingPrompt(projectData.guidelinesProfile.formattingRules)}`,
      projectData.guidelinesProfile?.citationStyle && `Citation style: ${projectData.guidelinesProfile.citationStyle}`,
      profileSection?.targetWordCount && `Target word count: ${JSON.stringify(profileSection.targetWordCount)}`,
      profileSection?.requiredSubheadings?.length &&
        `Required subheadings: ${profileSection.requiredSubheadings.join("; ")}`,
      profileSection?.instructions,
      profileSection?.rubric?.length && `Assessment requirements: ${profileSection.rubric.join("; ")}`,
      projectData.guidelinesProfile?.complianceRules?.length &&
        `Institutional compliance requirements: ${projectData.guidelinesProfile.complianceRules.join("; ")}`,
      legacySection?.instructions,
      legacySection?.requiredSubheadings?.length &&
        `Required subheadings: ${legacySection.requiredSubheadings.join("; ")}`,
      legacySection?.rubric?.length && `Assessment requirements: ${legacySection.rubric.join("; ")}`,
    ].filter((requirement): requirement is string => typeof requirement === "string" && requirement.trim().length > 0);
    if (expectedCredits !== OPERATION_TARIFFS.supervisorRevisionPerSection) {
      return NextResponse.json(
        { code: "QUOTE_STALE", error: "The revision cost changed. Request a new quote before continuing." },
        { status: 409 }
      );
    }

    const reservation = await reserveCredits({
      userId,
      amount: expectedCredits,
      operation: `supervisor-revision:${chapterKey}`,
      idempotencyKey,
    });
    reservationId = reservation.reservationId;
    if (!reservation.isNew) {
      if (reservation.status === "settled" && reservation.result) {
        settled = true;
        return NextResponse.json({
          ...(reservation.result as { success: boolean; updatedContent: string }),
          creditBalance: (await getCreditBalance(userId)).creditBalance,
        });
      }
      return NextResponse.json(
        { error: "This operation is already in progress. Retry with the same idempotency key." },
        { status: 409 }
      );
    }

    // 2. Build the multi-modal AI payload with Strict Formatting Guardrails
    const promptParts: any[] = [
      `You are an expert academic editor. A university supervisor has provided feedback on a student's research chapter.
      
      Original Chapter Content:
      ${currentChapterContent}

      Institutional requirements for this section:
      ${sectionRequirements.length ? sectionRequirements.join("\n") : "Preserve the existing structure and requirements."}
      
      Supervisor Feedback:
      ${feedbackText?.trim() || "See attached image for corrections."}
      
      Your explicit task: Rewrite the chapter to completely satisfy the supervisor's corrections.
      
      CRITICAL RULES - YOU MUST OBEY THESE STRICTLY:
      1. NO CHAPTER TITLES OR HEADINGS AT THE TOP: Do NOT output the chapter title at the beginning of your response. Start immediately with the first paragraph of the body text.
      2. NO EXCESSIVE BOLDING: Use bolding (**) extremely sparingly. Do not bold entire sentences or paragraphs.
      3. CLEAN PARAGRAPHING: Do NOT output HTML tags. Use standard double line breaks for paragraphs. Do not use markdown code blocks (\`\`\`md).
      4. NO CONVERSATIONAL FILLER: Do not write introductory phrases like "Here is the corrected chapter", "Sure", or "I have applied the changes". The very first word you output must be the actual beginning of the academic document text.
      5. ACADEMIC TONE: Maintain the formal academic tone, preserve existing citations, and ensure the structure remains intact unless the feedback explicitly asks you to change it.`
    ];

    // If the student uploaded a picture of their marked-up paper, add it to the vision payload
    if (imageFile) {
      const arrayBuffer = await imageFile.arrayBuffer();
      const base64Data = Buffer.from(arrayBuffer).toString("base64");
      promptParts.push({
        inlineData: {
          data: base64Data,
          mimeType: imageFile.type,
        },
      });
    }

    // 3. Generate the corrected rewrite using the Resilient Fallback Engine
    const currentWordCount = currentChapterContent.trim().split(/\s+/).length;
    const maxOutputTokens = Math.min(8_192, Math.ceil(currentWordCount * 1.6) + 500);
    const generation = await applyCorrectionsWithResiliency(promptParts, maxOutputTokens);
    let correctedText = generation.result.response.text().trim();

    // 4. Safety Cleanup: Strip out conversational intro phrases and markdown blocks
    correctedText = correctedText.replace(/```(md|markdown|html)?/gi, "").replace(/```/g, "").trim();
    correctedText = correctedText.replace(/^(Here is|Sure|Certainly|I have).*?\n/i, "").trim();

    // 5. Update the Firestore database with the new version
    const aiUsage = getGeminiUsageLog(generation.model, generation.result.response.usageMetadata);
    const responsePayload = {
      success: true,
      updatedContent: correctedText,
      creditsCharged: aiUsage.creditsCharged,
    };
    const updatedEditorContent = plainTextToEditorDocument(correctedText);
    const updatedContentHash = createHash("sha256").update(JSON.stringify(updatedEditorContent)).digest("hex");
    await settleCredits(userId, reservationId, responsePayload, async (transaction) => {
      const sectionRef = projectRef.collection("sections").doc(chapterKey);
      const sectionSnapshot = await transaction.get(sectionRef);
      const previous = sectionSnapshot.data();
      const previousVersion = Number(previous?.version) || 1;
      const previousContent = previous?.contentJson || plainTextToEditorDocument(currentChapterContent);
      const previousText = previous?.contentText || currentChapterContent;
      const previousHistoryRef = sectionRef.collection("versions").doc(`v${previousVersion}`);
      transaction.set(previousHistoryRef, {
        version: previousVersion,
        contentJson: previousContent,
        contentText: previousText,
        savedAt: previous?.updatedAt || FieldValue.serverTimestamp(),
      });
      transaction.set(sectionRef, {
        contentJson: updatedEditorContent,
        contentText: correctedText,
        contentHash: updatedContentHash,
        version: previousVersion + 1,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: userId,
      });
      transaction.update(projectRef, {
        [`content.${chapterKey}`]: correctedText,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }, aiUsage);
    settled = true;
    const creditBalance = await getCreditBalance(userId);

    return NextResponse.json({ ...responsePayload, creditBalance: creditBalance.creditBalance }, { status: 200 });

  } catch (error: any) {
    console.error("Error applying corrections:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release supervisor-revision credits:", releaseError);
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
        { code: "AI_TIMEOUT", error: "Supervisor revision timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }

    if (error.message === "Project not found.") {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error.message === "You do not have access to this project.") {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }

    // CATCH THE CUSTOM CASCADE FAILURE
    if (error.message === "ALL_MODELS_EXHAUSTED") {
      return NextResponse.json(
        { 
          code: "HIGH_TRAFFIC", 
          error: "Our System is currently facing exceptionally high traffic while processing these corrections. Please try again in a few minutes." 
        }, 
        { status: 503 }
      );
    }

    return NextResponse.json({ error: "Failed to apply supervisor feedback." }, { status: 500 });
  }
}
