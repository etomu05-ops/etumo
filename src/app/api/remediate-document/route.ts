import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { GEMINI_REQUEST_TIMEOUT_MS } from "@/lib/ai-config";
import { NextResponse } from "next/server";
import {
  billGeminiOperation,
  getAiCreditError,
  releaseGeminiOperation,
  reserveGeminiOperation,
} from "@/lib/ai-billing";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { OPERATION_TARIFFS } from "@/lib/pricing";

// Initialize AI without binding a specific model globally
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Utility to pause execution for backoff
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// --- THE RESILIENCY ENGINE (WITH DYNAMIC TEMPERATURE) ---
async function remediateDocumentWithResiliency(promptParts: any[], temperature: number) {
  // The Corrected Etomu Cascade
  const cascade = [
    "gemini-2.5-pro",
    "gemini-2.5-flash"
  ];

  const MAX_RETRIES_PER_MODEL = 2; 

  for (let i = 0; i < cascade.length; i++) {
    const currentModelName = cascade[i];

    // Inject the dynamic temperature into the model configuration for this specific attempt
    const model = genAI.getGenerativeModel({ 
      model: currentModelName,
      generationConfig: { temperature } 
    });

    for (let attempt = 1; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        console.log(`[Remediation - Attempt ${attempt}] Sending request to ${currentModelName} (Temp: ${temperature})...`);
        return {
          result: await model.generateContent(promptParts, { timeout: GEMINI_REQUEST_TIMEOUT_MS }),
          model: currentModelName,
        };
      } catch (error: any) {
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
  let userId: string | null = null;
  let reservationId: string | null = null;
  let settled = false;
  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Sign in to revise an academic document." }, { status: 401 });
    const formData = await req.formData();
    const file = formData.get("file") as File;
    const type = formData.get("type") as string;

    if (!file) {
      return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: "Turnitin reports must be between 1 byte and 10 MB." }, { status: 413 });
    }

    if (!["academic_edit", "citation_edit"].includes(type)) {
      return NextResponse.json({ error: "Choose a supported academic revision type." }, { status: 400 });
    }
    const temperature = type === "academic_edit" ? 0.35 : 0.2;

    const mimeType = file.type;
    const arrayBuffer = await file.arrayBuffer();
    const base64Data = Buffer.from(arrayBuffer).toString("base64");

    let specificRules = "";
    if (type === "academic_edit") {
      specificRules = `
      1. REVIEW FLAGGED TEXT: Visually scan the PDF and improve the clarity and academic tone of highlighted passages.
      2. PRESERVE MEANING: Do not alter factual claims or add unsupported interpretations.
      3. DO NOT MANIPULATE DETECTORS: This operation is for legitimate academic revision only.
      `;
    } else {
      specificRules = `
      1. REVIEW FLAGGED TEXT: Visually scan the PDF and improve the clarity of passages with red, pink, orange, or yellow highlights.
      2. PRESERVE CITATIONS: Keep all in-text citations exactly as they appear.
      3. DO NOT CLAIM SCORE REMOVAL: This operation is for legitimate academic review, not detector or score manipulation.
      `;
    }

    const prompt = `
      You are an expert academic editor, document reconstruction AI, and visual OCR system.
      I am providing you with a Turnitin Similarity Report PDF.
      
      YOUR TASK:
      Reconstruct the entire body of this document from start to finish. You must visually scan the document for colored highlights and apply the following STRICT RULES:
      
      ${specificRules}
      
      DOCUMENT RECONSTRUCTION RULES:
      4. PRESERVE UNFLAGGED TEXT EXACTLY: Any text with a plain white or transparent background is clean. You MUST output this text exactly as it is, word-for-word, to preserve the student's original work. Only apply rewrites to the highlighted sections mentioned above.
      5. REBUILD TABLES: If you encounter a table, you MUST reconstruct it perfectly using standard Markdown table format (using | and -). Do not write tables as plain text paragraphs.
      6. STRIP METADATA & ARTIFACTS: Completely ignore and remove page numbers, headers, footers, Turnitin report summaries, and similarity index pages at the end of the document. Only output the actual academic content.
      7. NO IMAGES: Ignore all images and graphs.
      8. FORMATTING: Use standard Markdown headings (###) for section titles. Use standard double line breaks for paragraphs.
      9. NO CONVERSATIONAL FILLER: Do not output "Here is the rewritten document" or any introduction. Your very first word must be the title or first word of the actual document.
    `;

    const promptParts = [
      { inlineData: { data: base64Data, mimeType } },
      prompt,
    ];

    // Process via our universal resiliency cascade, passing the required temperature
    reservationId = await reserveGeminiOperation(userId, "document-academic-revision", {
      minCredits: OPERATION_TARIFFS.originalityFullDocRevisionMin,
      purchasedOnly: true,
    });
    const generation = await remediateDocumentWithResiliency(promptParts, temperature);
    let remediatedText = generation.result.response.text().trim();

    // 🚨 BULLETPROOF CLEANUP: Uses `{3}` to avoid literal backticks breaking the build
    remediatedText = remediatedText.replace(/`{3}(md|markdown)?/gi, "").replace(/`{3}/g, "").trim();
    remediatedText = remediatedText.replace(/^(Here is|Sure|Certainly|I have rewritten).*?\n/i, "").trim();

    const billing = await billGeminiOperation({
      userId,
      operation: "document-academic-revision",
      reservationId,
      model: generation.model,
      usageMetadata: generation.result.response.usageMetadata,
      minCredits: OPERATION_TARIFFS.originalityFullDocRevisionMin,
    });
    settled = true;
    return NextResponse.json({ success: true, remediatedText, ...billing }, { status: 200 });

  } catch (error: any) {
    console.error("Error remediating document:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseGeminiOperation(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release document-revision credits:", releaseError);
      }
    }
    const billingError = getAiCreditError(error);
    if (billingError) {
      return NextResponse.json({
        code: billingError.code,
        error: billingError.message,
        ...(billingError.packages && { packages: billingError.packages }),
        ...billingError.details,
      }, { status: billingError.status });
    }

    if (error instanceof GoogleGenerativeAIAbortError) {
      return NextResponse.json(
        { code: "AI_TIMEOUT", error: "Document revision timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }

    // CATCH THE CUSTOM CASCADE FAILURE
    if (error.message === "ALL_MODELS_EXHAUSTED") {
      return NextResponse.json(
        { 
          error: "Our document reconstruction nodes are currently experiencing high traffic. Please try submitting the document again in a few seconds." 
        }, 
        { status: 503 }
      );
    }

    return NextResponse.json({ error: "Failed to process the document." }, { status: 500 });
  }
}
