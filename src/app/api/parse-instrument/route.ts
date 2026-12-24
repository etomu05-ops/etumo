import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { GEMINI_REQUEST_TIMEOUT_MS } from "@/lib/ai-config";
import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import {
  billGeminiOperation,
  getAiCreditError,
  releaseGeminiOperation,
  reserveGeminiOperation,
} from "@/lib/ai-billing";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { DOCX_MIME_TYPE, DocxTextExtractionError, extractDocxText, isDocxUpload } from "@/lib/docx-text";

// Initialize AI without binding a specific model globally
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Utility to pause execution for backoff
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// --- THE RESILIENCY ENGINE (MULTIMODAL INSTRUMENT PARSING) ---
async function parseInstrumentWithResiliency(promptParts: any[]) {
  // The Corrected Etomu Cascade
const cascade = [
  "gemini-2.5-pro",
  "gemini-2.5-flash"
];

  const MAX_RETRIES_PER_MODEL = 2; 

  for (let i = 0; i < cascade.length; i++) {
    const currentModelName = cascade[i];
    const model = genAI.getGenerativeModel({ model: currentModelName });

    for (let attempt = 1; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        console.log(`[Instrument Parse - Attempt ${attempt}] Sending request to ${currentModelName}...`);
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
  let instrumentId: string | null = null;
  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Sign in before digitizing a research instrument." }, { status: 401 });
    }
    const formData = await req.formData();
    const file = formData.get("file");

    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: "Research instruments must be between 1 byte and 10 MB." }, { status: 413 });
    }

    const isDocx = isDocxUpload(file);
    const mimeType = isDocx ? DOCX_MIME_TYPE : file.type;
    const supportedTypes = ["application/pdf", "text/plain", "image/png", "image/jpeg", "image/jpg"];

    if (!supportedTypes.includes(mimeType) && !isDocx) {
      return NextResponse.json(
        { error: "Upload a PDF, DOCX, TXT, PNG, or JPEG research instrument." },
        { status: 415 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const base64Data = buffer.toString("base64");

    // 🚨 UPDATED PROMPT: Now extracts the full text for the frontend preview
    const prompt = `
      You are an expert academic research assistant. Analyze this uploaded university data collection instrument (questionnaire or interview guide).
      
      1. Count the total number of primary questions asked. 
      2. Count the total number of distinct sections (e.g., Section A, Section B).
      3. Extract the entire questionnaire beautifully formatted in standard Markdown.
      
      CRITICAL RULES:
      1. Return ONLY a raw JSON object. Do not include markdown (like \`\`\`json) or conversational text.
      
      Expected JSON Format:
      {
        "questionCount": 14,
        "sectionCount": 3,
        "previewText": "### SECTION A: DEMOGRAPHICS\\n\\n1. What is your age?\\n2. What is your gender?"
      }
    `;

    const promptParts = isDocx
      ? [prompt, `Extracted text from the uploaded Word instrument:\n${await extractDocxText(buffer)}`]
      : [{ inlineData: { data: base64Data, mimeType } }, prompt];

    // Process via our universal resiliency cascade
    reservationId = await reserveGeminiOperation(userId, "instrument-parsing");
    const generation = await parseInstrumentWithResiliency(promptParts);
    let responseText = generation.result.response.text().trim();

    // 🚨 BULLETPROOF CLEANUP
    responseText = responseText.replace(/`{3}(json)?/gi, "").replace(/`{3}/g, "").trim();
    responseText = responseText.replace(/^(Here is|Sure|Certainly|I have).*?\n/i, "").trim();

    const jsonStart = responseText.indexOf('{');
    const jsonEnd = responseText.lastIndexOf('}');
    if (jsonStart !== -1 && jsonEnd !== -1) {
        responseText = responseText.substring(jsonStart, jsonEnd + 1);
    }

    let extractedData;
    try {
      extractedData = JSON.parse(responseText);
    } catch (parseError) {
      console.error("Failed to parse AI output as JSON. Cleaned payload:", responseText);
      return NextResponse.json(
        { error: "Failed to read the document structure correctly. Please try again." }, 
        { status: 500 }
      );
    }

    const questionCount = extractedData.questionCount;
    const sectionCount = extractedData.sectionCount;
    const previewText = extractedData.previewText;
    if (
      !Number.isSafeInteger(questionCount) || questionCount < 1 || questionCount > 100 ||
      !Number.isSafeInteger(sectionCount) || sectionCount < 1 || sectionCount > 50 ||
      typeof previewText !== "string" || !previewText.trim() || previewText.length > 50_000
    ) {
      return NextResponse.json(
        { error: "The document did not produce a valid questionnaire with 1-100 questions and readable text." },
        { status: 422 }
      );
    }

    // Generate a unique ID and save a draft to the database
    const instrumentRef = await getAdminDb().collection("instruments").add({
      createdByUid: userId,
      userId: null,
      status: "pending_payment",
      questionCount,
      sectionCount,
      previewText,
      createdAt: FieldValue.serverTimestamp(),
    });
    instrumentId = instrumentRef.id;
    const billing = await billGeminiOperation({
      userId,
      operation: "instrument-parsing",
      reservationId,
      model: generation.model,
      usageMetadata: generation.result.response.usageMetadata,
    });
    settled = true;

    return NextResponse.json({ 
      success: true, 
      instrumentId: instrumentRef.id,
      ...billing,
      ...extractedData 
    }, { status: 200 });

  } catch (error: any) {
    console.error("Error parsing instrument:", error);
    if (instrumentId && !settled) {
      try {
        await getAdminDb().collection("instruments").doc(instrumentId).delete();
      } catch (cleanupError) {
        console.error("Failed to remove an unbilled instrument draft:", cleanupError);
      }
    }
    if (reservationId && userId && !settled) {
      try {
        await releaseGeminiOperation(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release instrument-parsing credits:", releaseError);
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

    if (error instanceof DocxTextExtractionError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof GoogleGenerativeAIAbortError) {
      return NextResponse.json(
        { code: "AI_TIMEOUT", error: "Instrument parsing timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }
    // CATCH THE CUSTOM CASCADE FAILURE
    if (error.message === "ALL_MODELS_EXHAUSTED") {
      return NextResponse.json(
        { 
          error: "Our document parsing nodes are currently experiencing high traffic. Please try uploading your instrument again in a few seconds." 
        }, 
        { status: 503 }
      );
    }

    return NextResponse.json({ error: "Failed to analyze the document. Please try again." }, { status: 500 });
  }
}
