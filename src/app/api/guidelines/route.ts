import { GoogleGenerativeAI, GoogleGenerativeAIAbortError } from "@google/generative-ai";
import { NextResponse } from "next/server";
import { GEMINI_REQUEST_TIMEOUT_MS, getGeminiGenerationConfig } from "@/lib/ai-config";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getGeminiUsageLog } from "@/lib/ai-usage";
import { getFormattingSummary, normalizeGuidelinesFormattingRules } from "@/lib/guidelines-profile";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";
import type { GuidelinesProfile, GuidelineSection } from "@/types";
import {
  DocxTextExtractionError,
  extractDocxText,
  isDocxUpload,
} from "@/lib/docx-text";

// Upgraded to the maximum quality Pro model
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

interface ParsedGuidelineSection extends GuidelineSection {
  key: string;
  label: string;
  targetWords?: number | { min?: number; max?: number };
}

interface ParsedGuidelines {
  isCustomized: true;
  formattingRules: string;
  citationStyle?: string;
  complianceRules?: string[];
  structure: ParsedGuidelineSection[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWordTarget(value: unknown): value is number | { min?: number; max?: number } {
  const isValidCount = (count: unknown): count is number =>
    typeof count === "number" && Number.isSafeInteger(count) && count > 0 && count <= 4_000;
  if (typeof value === "number") return isValidCount(value);
  if (!isRecord(value)) return false;
  const min = value.min;
  const max = value.max;
  if (min === undefined && max === undefined) return false;
  if (min !== undefined && !isValidCount(min)) return false;
  if (max !== undefined && !isValidCount(max)) return false;
  return typeof min !== "number" || typeof max !== "number" || min <= max;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length <= 50 &&
    value.every((item) => typeof item === "string" && item.length <= 500);
}

function parseFormattingRules(value: unknown) {
  const profile = normalizeGuidelinesFormattingRules(value);
  return { profile, summary: getFormattingSummary(profile) };
}

function parseGuidelines(value: unknown, fileName: string): {
  guidelines: ParsedGuidelines;
  profile: GuidelinesProfile;
} {
  if (
    !isRecord(value) ||
    value.isCustomized !== true ||
    !Array.isArray(value.structure) ||
    value.structure.length === 0 ||
    value.structure.length > 100 ||
    (value.citationStyle !== undefined &&
      (typeof value.citationStyle !== "string" || value.citationStyle.length > 200)) ||
    (value.complianceRules !== undefined &&
      (!isStringList(value.complianceRules) ||
        value.complianceRules.some((rule) => !rule.trim())))
  ) {
    throw new Error("The handbook did not produce a valid guideline profile.");
  }
  const formatting = parseFormattingRules(value.formattingRules);

  const keys = new Set<string>();
  const structure: ParsedGuidelineSection[] = value.structure.map((rawSection, order) => {
    if (
      !isRecord(rawSection) ||
      typeof rawSection.key !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(rawSection.key) ||
      keys.has(rawSection.key) ||
      typeof rawSection.label !== "string" ||
      !rawSection.label.trim() ||
      rawSection.label.length > 300
    ) {
      throw new Error("The handbook contains an invalid or duplicate section.");
    }
    keys.add(rawSection.key);

    const rawTarget = rawSection.targetWordCount ?? rawSection.targetWords;
    if (rawTarget !== undefined && !isWordTarget(rawTarget)) {
      throw new Error("Section word counts must be between 1 and 4,000 words.");
    }
    if (
      (rawSection.requiredSubheadings !== undefined && !isStringList(rawSection.requiredSubheadings)) ||
      (rawSection.rubric !== undefined && !isStringList(rawSection.rubric)) ||
      (rawSection.instructions !== undefined &&
        (typeof rawSection.instructions !== "string" || rawSection.instructions.length > 5_000))
    ) {
      throw new Error("The handbook contains invalid section requirements.");
    }

    return {
      id: rawSection.key,
      key: rawSection.key,
      title: rawSection.label.trim(),
      label: rawSection.label.trim(),
      order,
      ...(rawTarget !== undefined && { targetWordCount: rawTarget }),
      ...(isStringList(rawSection.requiredSubheadings) && { requiredSubheadings: rawSection.requiredSubheadings }),
      ...(typeof rawSection.instructions === "string" && { instructions: rawSection.instructions }),
      ...(isStringList(rawSection.rubric) && { rubric: rawSection.rubric }),
    };
  });

  const guidelines: ParsedGuidelines = {
    isCustomized: true,
    formattingRules: formatting.summary,
    ...(typeof value.citationStyle === "string" && { citationStyle: value.citationStyle }),
    ...(isStringList(value.complianceRules) && { complianceRules: value.complianceRules }),
    structure,
  };
  return {
    guidelines,
    profile: {
      version: 1,
      formattingRules: formatting.profile,
      ...(guidelines.citationStyle && { citationStyle: guidelines.citationStyle }),
      ...(guidelines.complianceRules && { complianceRules: guidelines.complianceRules }),
      sourceFileName: fileName.slice(0, 255),
      sections: structure.map(({ id, title, order, targetWordCount, requiredSubheadings, instructions, rubric }) => ({
        id,
        title,
        order,
        ...(targetWordCount !== undefined && { targetWordCount }),
        ...(requiredSubheadings && { requiredSubheadings }),
        ...(instructions && { instructions }),
        ...(rubric && { rubric }),
      })),
    },
  };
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
    const fileValue = formData.get("file");
    const projectIdValue = formData.get("projectId");
    const expectedCreditsValue = formData.get("expectedCredits");

    if (
      fileValue === null ||
      typeof fileValue === "string" ||
      typeof projectIdValue !== "string" ||
      !projectIdValue.trim() ||
      projectIdValue.includes("/") ||
      typeof expectedCreditsValue !== "string" ||
      !/^\d+$/.test(expectedCreditsValue)
    ) {
      return NextResponse.json({ error: "Missing file or project ID" }, { status: 400 });
    }
    if (fileValue.size > 20 * 1024 * 1024) {
      return NextResponse.json({ error: "The guideline file must be 20 MB or smaller." }, { status: 413 });
    }
    const isDocx = isDocxUpload(fileValue);
    if (!["application/pdf", "text/plain", "image/png", "image/jpeg", "image/webp"].includes(fileValue.type) &&
      !isDocx) {
      return NextResponse.json({ error: "Upload a PDF, DOCX, TXT, PNG, JPEG, or WebP guideline file." }, { status: 415 });
    }

    const file = fileValue;
    const projectId = projectIdValue;
    const expectedCredits = Number(expectedCreditsValue);

    if (expectedCredits !== OPERATION_TARIFFS.guidelineParse) {
      return NextResponse.json(
        { code: "QUOTE_STALE", error: "The guideline parsing cost changed. Request a new quote before continuing." },
        { status: 409 }
      );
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

    const reservation = await reserveCredits({
      userId,
      amount: expectedCredits,
      operation: "guideline-parse",
      idempotencyKey,
    });
    reservationId = reservation.reservationId;
    if (!reservation.isNew) {
      if (reservation.status === "settled" && reservation.result) {
        settled = true;
        return NextResponse.json({
          ...(reservation.result as { success: boolean; guidelines: unknown }),
          creditBalance: (await getCreditBalance(userId)).creditBalance,
        });
      }
      return NextResponse.json(
        { error: "This operation is already in progress. Retry with the same idempotency key." },
        { status: 409 }
      );
    }

    const prompt = `
      Analyze the attached university research guidelines.
      Extract the exact section structure in its required order, formatting requirements, citation style, target word counts,
      required subheadings, rubric requirements, and any relevant compliance rules.
      
      You MUST respond with a valid JSON object using this exact schema:
      {
        "isCustomized": true,
        "formattingRules": {
          "fontFamily": "Times New Roman",
          "fontSizePt": 12,
          "lineSpacing": 1.5,
          "alignment": "justify",
          "firstLineIndentInches": 0.5,
          "marginsInches": { "top": 1, "right": 1, "bottom": 1, "left": 1 },
          "additionalRules": ["A formatting requirement not represented by these fields"]
        },
        "citationStyle": "Required style, if specified",
        "complianceRules": ["Institutional compliance requirement"],
        "structure": [
          {
            "key": "chapter1",
            "label": "Exact section title",
            "targetWordCount": { "min": 1000, "max": 1500 },
            "requiredSubheadings": ["Required heading"],
            "instructions": "Section-specific instructions",
            "rubric": ["Assessment requirement"]
          }
        ]
      }
      
      CRITICAL RULES:
      1. Use camelCase for the "key" (e.g., "chapter1", "chapter2", "appendices").
      2. Preserve section titles and order exactly as stated by the institution.
      3. Do not invent sections, word counts, rubric items, or formatting requirements that are not in the file.
      4. Return ONLY the JSON object. Do not include markdown formatting blocks like \`\`\`json.
      5. Include only formatting fields explicitly stated in the handbook; use numbers for sizes, spacing, indentation, and margins. Use only "left", "center", "right", or "justify" for alignment. Leave formattingRules as {} when no formatting requirements are stated. Put other formatting requirements in additionalRules as short strings.
    `;

    let documentText: string | undefined;
    let inlineData: { data: string; mimeType: string } | undefined;
    if (isDocx) {
      documentText = await extractDocxText(Buffer.from(await file.arrayBuffer()));
    } else if (file.type === "text/plain") {
      documentText = await file.text();
      if (!documentText.trim()) {
        throw new Error("The uploaded text file is empty.");
      }
    } else {
      inlineData = {
        data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        mimeType: file.type,
      };
    }

    const modelName = "gemini-2.5-pro";
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig: getGeminiGenerationConfig(modelName, { maxOutputTokens: 4_096 }),
    });
    const input = inlineData
      ? [prompt, { inlineData }]
      : `${prompt}\n\nGuideline document:\n${documentText}`;
    const result = await model.generateContent(input, { timeout: GEMINI_REQUEST_TIMEOUT_MS });
    let jsonText = result.response.text().trim();
    jsonText = jsonText.split("```json").join("").split("```").join("").trim();

    const { guidelines: parsedGuidelines, profile: guidelinesProfile } =
      parseGuidelines(JSON.parse(jsonText) as unknown, file.name);
    const aiUsage = getGeminiUsageLog(modelName, result.response.usageMetadata);
    const responsePayload = {
      success: true,
      guidelines: parsedGuidelines,
      guidelinesProfile,
      creditsCharged: aiUsage.creditsCharged,
    };
    await settleCredits(userId, reservationId, responsePayload, (transaction) => {
      transaction.update(projectRef, {
        guidelines: parsedGuidelines,
        guidelinesProfile,
      });
    }, aiUsage);
    settled = true;
    return NextResponse.json({
      ...responsePayload,
      creditBalance: (await getCreditBalance(userId)).creditBalance,
    }, { status: 200 });

  } catch (error: any) {
    console.error("Error parsing guidelines:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release guideline-parse credits:", releaseError);
      }
    }
    if (error instanceof DocxTextExtractionError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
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
        { code: "AI_TIMEOUT", error: "Guideline parsing timed out. Reserved credits were released; please retry." },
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
          error: "Our System is currently facing high traffic while reading your document. Please try again." 
        }, 
        { status: 503 }
      );
    }

    // Default fallback for generic parsing errors
    return NextResponse.json({ error: "Failed to parse the guideline document." }, { status: 500 });
  }
}
