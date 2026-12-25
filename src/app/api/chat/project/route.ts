import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { NextResponse } from "next/server";
import { GEMINI_REQUEST_TIMEOUT_MS, getGeminiGenerationConfig } from "@/lib/ai-config";
import {
  billGeminiOperation,
  getAiCreditError,
  releaseGeminiOperation,
  reserveGeminiOperation,
} from "@/lib/ai-billing";
import { getGeminiUsageLog } from "@/lib/ai-usage";
import { getCreditBalance } from "@/lib/credits";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface ProposedChange {
  sectionKey: string;
  sectionLabel: string;
  summary: string;
  updatedText: string;
}

const MAX_PROJECT_CONTEXT_CHARS = 36_000;

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}

async function generateWithCascade(prompt: string, systemInstruction: string) {
  const cascade = ["gemini-2.5-pro", "gemini-2.5-flash"];
  let lastError: unknown;
  for (const modelName of cascade) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction,
        generationConfig: getGeminiGenerationConfig(modelName, {
          maxOutputTokens: 8_192,
          temperature: 0.35,
          responseMimeType: "application/json",
        }),
      });
      const result = await model.generateContent(prompt, {
        timeout: GEMINI_REQUEST_TIMEOUT_MS,
      });
      return { modelName, result };
    } catch (err) {
      lastError = err;
      if (err instanceof GoogleGenerativeAIAbortError) throw err;
    }
  }
  throw lastError;
}

export async function POST(req: Request) {
  let userId: string | null = null;
  let reservationId: string | null = null;
  let settled = false;

  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Please sign in to chat with your Project AI." }, { status: 401 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request JSON." }, { status: 400 });
    }

    const { projectId, messages: rawMessages, sectionLabels } = (body || {}) as {
      projectId?: unknown;
      messages?: unknown;
      sectionLabels?: unknown;
    };

    if (typeof projectId !== "string" || !projectId.trim() || projectId.includes("/") || projectId.length > 128) {
      return NextResponse.json({ error: "A valid projectId is required." }, { status: 400 });
    }
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      return NextResponse.json({ error: "Provide at least one message." }, { status: 400 });
    }

    const messages: ChatMessage[] = rawMessages
      .slice(-14)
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
        content: m.content.trim().slice(0, 3_000),
      }));

    if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
      return NextResponse.json({ error: "The latest message must be from the user." }, { status: 400 });
    }

    const projectRef = getAdminDb().collection("projects").doc(projectId);
    const projectSnapshot = await projectRef.get();
    if (!projectSnapshot.exists) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    const project = projectSnapshot.data()!;
    if (project.userId !== userId && project.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }

    const labelMap: Record<string, string> = {};
    if (typeof sectionLabels === "object" && sectionLabels !== null && !Array.isArray(sectionLabels)) {
      for (const [k, v] of Object.entries(sectionLabels as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) labelMap[k] = v.trim();
      }
    }

    const contentRecord = (project.content && typeof project.content === "object"
      ? project.content
      : {}) as Record<string, unknown>;
    const availableSectionKeys = Object.entries(contentRecord)
      .filter(([key, val]) => key !== "guidelines" && typeof val === "string" && val.trim().length > 0)
      .map(([key]) => key);

    let remainingChars = MAX_PROJECT_CONTEXT_CHARS;
    const perSectionCap = availableSectionKeys.length > 0
      ? Math.max(2_000, Math.floor(MAX_PROJECT_CONTEXT_CHARS / availableSectionKeys.length))
      : MAX_PROJECT_CONTEXT_CHARS;

    const sectionBlocks: string[] = [];
    for (const key of availableSectionKeys) {
      const fullText = String(contentRecord[key] || "");
      const slice = fullText.slice(0, Math.min(perSectionCap, remainingChars));
      remainingChars -= slice.length;
      const label = labelMap[key] || key;
      const truncatedNote = fullText.length > slice.length ? " [TRUNCATED]" : "";
      sectionBlocks.push(`### SECTION key="${key}" label="${label}"${truncatedNote}\n${slice}`);
      if (remainingChars <= 0) break;
    }

    const guidelinesProfile = project.guidelinesProfile
      ? JSON.stringify(project.guidelinesProfile).slice(0, 2_500)
      : "None uploaded";

    const systemInstruction = `You are Etomu Research Director — an elite, thoughtful, collaborative academic research advisor embedded inside the user's Etomu project.

Your capabilities:
1. Answer any question about the user's research project with depth and clarity (methodology, research design, literature gap, objectives, variables, sampling, data analysis, coherence, citations, formatting).
2. Explain trade-offs clearly (e.g., quantitative vs qualitative vs mixed methods, cross-sectional vs longitudinal, survey vs interview).
3. Ask sharp, concise follow-up questions whenever a decision or preference would meaningfully improve the project or before making broad changes.
4. When the user explicitly asks to modify, rewrite, update, or switch something in their document (for example: "Can we use quantitative research instead of qualitative?"), provide:
   - A clear explanation of what will change and why
   - Any smart follow-up questions in "followUpQuestions"
   - Concrete section updates in "proposedChanges" using ONLY exact section keys from the provided project context!
   - When proposing an edit for a section, write the COMPLETE updated text for that section in "updatedText" (preserve existing headings, structure, citations, and content that should not change — never invent fake citations).
   - If the user is only asking a question or brainstorming (or needs to answer a clarifying question first before rewriting), return "proposedChanges": [].

STRICT OUTPUT FORMAT — return ONLY valid JSON matching this schema:
{
  "reply": "Clear, helpful, well-structured response explaining your answer or edits.",
  "followUpQuestions": ["Short follow-up question 1?", "Short follow-up question 2?"],
  "proposedChanges": [
    {
      "sectionKey": "exact_key_from_context",
      "sectionLabel": "Human readable label",
      "summary": "Brief 1-sentence summary of what changed in this section.",
      "updatedText": "Full updated text for the section (Markdown headings allowed)."
    }
  ]
}`;

    const conversationHistory = messages
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
      .join("\n\n");

    const fullPrompt = `PROJECT TOPIC: ${typeof project.topic === "string" ? project.topic : "Untitled project"}
GUIDELINES PROFILE: ${guidelinesProfile}
AVAILABLE SECTION KEYS: ${availableSectionKeys.join(", ") || "None yet"}

CURRENT DOCUMENT CONTENT:
${sectionBlocks.join("\n\n") || "(No sections generated yet)"}

CONVERSATION:
${conversationHistory}

Respond strictly as JSON following the required schema.`;

    reservationId = await reserveGeminiOperation(userId, "project-ai-chat");

    const { modelName, result } = await generateWithCascade(fullPrompt, systemInstruction);
    const rawText = result.response.text().trim();
    const usage = getGeminiUsageLog(modelName, result.response.usageMetadata);

    const billing = await billGeminiOperation({
      userId,
      operation: "project-ai-chat",
      reservationId,
      usage,
    });
    settled = true;

    const parsed = extractJsonObject(rawText);
    const reply =
      parsed && typeof parsed.reply === "string" && parsed.reply.trim()
        ? parsed.reply.trim()
        : rawText;

    const followUpQuestions =
      parsed && Array.isArray(parsed.followUpQuestions)
        ? parsed.followUpQuestions
            .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
            .map((q) => q.trim().slice(0, 220))
            .slice(0, 4)
        : [];

    const validKeySet = new Set(availableSectionKeys);
    const proposedChanges: ProposedChange[] =
      parsed && Array.isArray(parsed.proposedChanges)
        ? parsed.proposedChanges
            .filter(
              (c): c is ProposedChange =>
                typeof c === "object" &&
                c !== null &&
                typeof (c as ProposedChange).sectionKey === "string" &&
                validKeySet.has((c as ProposedChange).sectionKey) &&
                typeof (c as ProposedChange).updatedText === "string" &&
                (c as ProposedChange).updatedText.trim().length > 0
            )
            .slice(0, 5)
            .map((c) => ({
              sectionKey: c.sectionKey,
              sectionLabel: labelMap[c.sectionKey] || c.sectionLabel || c.sectionKey,
              summary: typeof c.summary === "string" && c.summary.trim()
                ? c.summary.trim().slice(0, 260)
                : "Updated section based on your request.",
              updatedText: c.updatedText.trim(),
            }))
        : [];

    const updatedBalance = (await getCreditBalance(userId)).creditBalance;

    return NextResponse.json({
      reply,
      followUpQuestions,
      proposedChanges,
      creditsCharged: billing.creditsCharged,
      creditBalance: updatedBalance,
      model: modelName,
    });
  } catch (error) {
    console.error("Project AI chat failed:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseGeminiOperation(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release project-ai-chat credits:", releaseError);
      }
    }
    const billingError = getAiCreditError(error);
    if (billingError) {
      return NextResponse.json(
        {
          code: billingError.code,
          error: billingError.message,
          ...(billingError.packages && { packages: billingError.packages }),
          ...billingError.details,
        },
        { status: billingError.status }
      );
    }
    if (error instanceof GoogleGenerativeAIAbortError) {
      return NextResponse.json(
        { code: "AI_TIMEOUT", error: "Project AI timed out. Reserved credits were released; please retry." },
        { status: 504 }
      );
    }
    return NextResponse.json(
      { error: "Unable to process your project chat request right now." },
      { status: 500 }
    );
  }
}
