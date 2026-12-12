import { GoogleGenerativeAI } from "@google/generative-ai";
import { NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/lib/server-auth";

// Initialize AI without binding a specific model globally
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

// Utility to pause execution for backoff
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// --- THE RESILIENCY ENGINE (CONCURRENT CHUNK PROCESSING) ---
async function remediateChunkWithResiliency(prompt: string, temperature: number) {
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
        console.log(`[Chunk Rewrite - Attempt ${attempt}] Sending request to ${currentModelName} (Temp: ${temperature})...`);
        return await model.generateContent(prompt);
      } catch (error: any) {
        // Detect 503 Service Unavailable or High Demand errors
        const isTrafficError = 
          error.status === 503 || 
          error.message?.includes("503") || 
          error.message?.includes("high demand");
        
        if (isTrafficError) {
          if (attempt < MAX_RETRIES_PER_MODEL) {
            const delay = 1000 * attempt; 
            console.warn(`Traffic spike on ${currentModelName}. Retrying chunk in ${delay}ms...`);
            await sleep(delay);
          } else {
            console.warn(`Exhausted retries for ${currentModelName}. Cascading chunk to next model.`);
            break; // Move to the next model in the cascade array
          }
        } else {
          // If it's a 400 Bad Request, context limit, or API key issue, throw immediately
          throw error; 
        }
      }
    }
  }
  
  throw new Error("ALL_MODELS_EXHAUSTED");
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Sign in to use academic text revision." }, { status: 401 });
    }
    const { flaggedTexts, type } = await req.json();

    if (!flaggedTexts || !Array.isArray(flaggedTexts) || flaggedTexts.length === 0) {
      return NextResponse.json({ error: "No text provided for rewriting." }, { status: 400 });
    }
    if (flaggedTexts.length > 10 || flaggedTexts.some((text) =>
      typeof text !== "string" || text.length > 8_000
    )) {
      return NextResponse.json({ error: "Submit at most 10 text passages of 8,000 characters or fewer." }, { status: 413 });
    }
    if (!["academic_edit", "citation_edit"].includes(type)) {
      return NextResponse.json({
        error: "This operation only supports legitimate academic clarity or citation-preserving revision.",
      }, { status: 400 });
    }

    const temperature = type === "academic_edit" ? 0.35 : 0.2;

    // We process the array of flagged strings concurrently to speed up the response
    const rewritePromises = flaggedTexts.map(async (text) => {
      try {
        let prompt = "";

        if (type === "academic_edit") {
          prompt = `
            You are an expert academic editor. Improve the following passage for clarity, formality, coherence, and academic tone.
            
            CRITICAL RULES - YOU MUST OBEY THESE STRICTLY:
            1. Preserve the author's meaning and all factual claims.
            2. Preserve citation text, names, dates, and references exactly.
            3. Do not claim to bypass detectors or alter similarity scores.
            4. Output only the revised academic text. No conversational filler or markdown code blocks.
            
            Text to rewrite:
            "${text}"
          `;
        } else {
          prompt = `
            You are an expert academic editor. Improve the following passage while protecting citations and attribution.
            
            CRITICAL RULES - YOU MUST OBEY THESE STRICTLY:
            1. Preserve every in-text citation exactly as written.
            2. Preserve factual meaning and do not invent sources.
            3. Improve sentence structure and academic clarity without attempting to manipulate originality tools.
            4. Output only the revised text. No conversational filler or markdown code blocks.
            
            Text to rewrite:
            "${text}"
          `;
        }

        // Process this specific chunk via our universal resiliency cascade
        const result = await remediateChunkWithResiliency(prompt, temperature);
        let rewrittenText = result.response.text().trim();

        // 🚨 SAFETY CLEANUP: Safely strips out markdown blocks using RegExp to prevent Vercel build errors
        rewrittenText = rewrittenText.replace(new RegExp("```(md|markdown|html|text)?", "gi"), "");
        rewrittenText = rewrittenText.replace(new RegExp("```", "g"), "").trim();
        rewrittenText = rewrittenText.replace(/^(Here is|Sure|Certainly|I have|Here's|The rewritten).*?\n/i, "").trim();

        return {
          original: text,
          rewritten: rewrittenText
        };
      } catch (innerError) {
        console.error("Error rewriting a specific chunk, gracefully degrading:", innerError);
        // Failsafe: If a single chunk completely exhausts the cascade, return the original text 
        // instead of crashing the entire Promise.all array.
        return {
          original: text,
          rewritten: text 
        };
      }
    });

    // Wait for all concurrent rewrites to finish
    const cleanedResults = await Promise.all(rewritePromises);

    return NextResponse.json({ success: true, cleanedData: cleanedResults }, { status: 200 });

  } catch (error) {
    console.error("Error in remediation engine:", error);
    return NextResponse.json(
      { error: "Failed to process the text rewriting pipeline." },
      { status: 500 }
    );
  }
}
