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
import { getAdminDb } from "@/lib/firebase-admin";

// Initialize AI without binding a specific model globally
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Utility to pause execution for backoff
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// --- THE RESILIENCY ENGINE (DATA ANALYSIS) ---
async function generateSummaryWithResiliency(prompt: string) {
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
        console.log(`[Data Analysis - Attempt ${attempt}] Sending request to ${currentModelName}...`);
        return {
          result: await model.generateContent(prompt, { timeout: GEMINI_REQUEST_TIMEOUT_MS }),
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
          // If it's a context limit hit or API key issue, throw immediately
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
    if (!userId) {
      return NextResponse.json({ error: "Sign in to generate a response summary." }, { status: 401 });
    }
    const body = await req.json();
    const { instrumentId, responses, questionCount } = body;
    if (
      typeof instrumentId !== "string" ||
      !instrumentId.trim() ||
      instrumentId.includes("/") ||
      !Array.isArray(responses) ||
      !Number.isSafeInteger(questionCount) ||
      questionCount < 1 ||
      questionCount > 100
    ) {
      return NextResponse.json({ error: "A valid instrument and response set are required." }, { status: 400 });
    }

    const instrumentSnapshot = await getAdminDb().collection("instruments").doc(instrumentId).get();
    if (!instrumentSnapshot.exists) {
      return NextResponse.json({ error: "Research instrument not found." }, { status: 404 });
    }
    if (instrumentSnapshot.data()?.userId !== userId) {
      return NextResponse.json({ error: "You do not have access to this research instrument." }, { status: 403 });
    }
    if (responses.length === 0) {
      return NextResponse.json({ error: "Not enough data to analyze yet." }, { status: 400 });
    }
    if (responses.length > 10_000) {
      return NextResponse.json({ error: "This response set is too large to summarize." }, { status: 413 });
    }

    const prompt = `
      You are an expert Data Analyst and Academic Researcher. 
      I am providing you with raw survey data collected from ${responses.length} respondents across ${questionCount} questions.
      
      YOUR TASK:
      Write a comprehensive "Data Presentation and Analysis" summary (suitable for Chapter 4 of a research report) based strictly on these responses.
      
      CRITICAL RULES:
      1. Identify the most common trends, majority sentiments, and any notable outliers.
      2. Use percentages where logical (e.g., "Out of the ${responses.length} respondents, approximately X% indicated...").
      3. Structure the output with clear, professional Markdown headings (###).
      4. Do NOT use conversational filler like "Here is the summary". Start directly with the analysis.
      
      RAW DATA TO ANALYZE:
      ${JSON.stringify(responses, null, 2)}
    `;

    // Process via our universal resiliency cascade
    reservationId = await reserveGeminiOperation(userId, "questionnaire-response-summary");
    const generation = await generateSummaryWithResiliency(prompt);
    let summaryText = generation.result.response.text().trim();

    // 🚨 BULLETPROOF CLEANUP: Strip out accidental code blocks or conversational filler
    summaryText = summaryText.replace(/`{3}(md|markdown)?/gi, "").replace(/`{3}/g, "").trim();
    summaryText = summaryText.replace(/^(Here is|Sure|Certainly|I have analyzed).*?\n/i, "").trim();

    const billing = await billGeminiOperation({
      userId,
      operation: "questionnaire-response-summary",
      reservationId,
      model: generation.model,
      usageMetadata: generation.result.response.usageMetadata,
    });
    settled = true;
    return NextResponse.json({ success: true, summary: summaryText, ...billing }, { status: 200 });

  } catch (error: any) {
    console.error("Error generating AI summary:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseGeminiOperation(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release response-summary credits:", releaseError);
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
        { code: "AI_TIMEOUT", error: "Summary generation timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }

    // CATCH THE CUSTOM CASCADE FAILURE
    if (error.message === "ALL_MODELS_EXHAUSTED") {
      return NextResponse.json(
        { 
          error: "Our data analysis nodes are currently experiencing high traffic. Please try generating the summary again in a few seconds." 
        }, 
        { status: 503 }
      );
    }

    return NextResponse.json({ error: "Failed to generate AI insights." }, { status: 500 });
  }
}
