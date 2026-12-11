import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { getCreditBalance } from "@/lib/credits";
import {
  getCustomHighlightPromptCost,
  getQuickHighlightEditCost,
  getSectionGenerationCost,
  getSimilarityAndAiPolishCost,
  OPERATION_TARIFFS,
} from "@/lib/pricing";

type QuoteOperation = "generate-section" | "supervisor-revision" | "guideline-parse" | "highlight-edit";
type HighlightAction = "quick-edit" | "similarity-polish" | "custom-prompt";

function isValidId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("/");
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const body = await req.json();
    const operation = body?.operation as QuoteOperation;
    const { projectId, chapterKey } = body || {};
    const highlightAction = body?.highlightAction as HighlightAction;
    const highlightWordCount = body?.wordCount;
    const highlightPrompt = body?.prompt;
    if (
      !["generate-section", "supervisor-revision", "guideline-parse", "highlight-edit"].includes(operation) ||
      !isValidId(projectId) ||
      (operation !== "guideline-parse" &&
        (typeof chapterKey !== "string" || !/^[A-Za-z0-9_-]+$/.test(chapterKey)))
      || (operation === "highlight-edit" &&
        (!["quick-edit", "similarity-polish", "custom-prompt"].includes(highlightAction) ||
          !Number.isSafeInteger(highlightWordCount) ||
          highlightWordCount < 1 ||
          highlightWordCount > 500 ||
          (highlightAction === "custom-prompt" &&
            (typeof highlightPrompt !== "string" || !highlightPrompt.trim() || highlightPrompt.length > 1_000)) ||
          (highlightAction !== "custom-prompt" && highlightPrompt !== undefined)))
    ) {
      return NextResponse.json({ error: "A valid credit quote request is required." }, { status: 400 });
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
    const profileStructure = Array.isArray(project.guidelinesProfile?.sections)
      ? project.guidelinesProfile.sections.map((section: { id: string; title: string; targetWordCount?: unknown }) => ({
          key: section.id,
          label: section.title,
          targetWordCount: section.targetWordCount,
        }))
      : null;
    const structure = profileStructure?.length
      ? profileStructure
      : project.guidelines?.isCustomized && Array.isArray(project.guidelines?.structure)
        ? project.guidelines.structure
        : [];

    let action: string;
    let requiredCredits: number;
    if (operation === "generate-section") {
      const section = structure.find((item: { key?: unknown }) => item.key === chapterKey);
      if (!section) {
        return NextResponse.json({ error: "The requested section is not in this project." }, { status: 400 });
      }
      const rawTarget =
        section.targetWordCount?.max ??
        section.targetWordCount?.min ??
        section.targetWords?.max ??
        section.targetWords?.min ??
        section.targetWords;
      const target = Number(rawTarget);
      if (rawTarget === undefined || rawTarget === null || !Number.isSafeInteger(target) || target <= 0) {
        return NextResponse.json(
          { error: "This section has no valid word-count target in the uploaded guidelines." },
          { status: 400 }
        );
      }
      const targetWordCount = target;
      if (targetWordCount > 4_000) {
        return NextResponse.json(
          { error: "Section generation is limited to 4,000 target words." },
          { status: 400 }
        );
      }
      action = `Generate ${section.label || "research section"}`;
      requiredCredits = getSectionGenerationCost(targetWordCount);
    } else if (operation === "supervisor-revision") {
      if (typeof project.content?.[chapterKey] !== "string" || !project.content[chapterKey].trim()) {
        return NextResponse.json({ error: "There is no saved section to revise." }, { status: 400 });
      }
      const section = structure.find((item: { key?: unknown }) => item.key === chapterKey);
      action = `Apply supervisor revisions to ${section?.label || "this section"}`;
      requiredCredits = OPERATION_TARIFFS.supervisorRevisionPerSection;
    } else if (operation === "highlight-edit") {
      if (typeof project.content?.[chapterKey] !== "string" || !project.content[chapterKey].trim()) {
        return NextResponse.json({ error: "There is no saved section to edit." }, { status: 400 });
      }
      if (highlightAction === "quick-edit") {
        action = `Quick academic edit of ${highlightWordCount} words`;
        requiredCredits = getQuickHighlightEditCost(highlightWordCount);
      } else if (highlightAction === "similarity-polish") {
        action = `Similarity and AI polish of ${highlightWordCount} words`;
        requiredCredits = getSimilarityAndAiPolishCost(highlightWordCount);
      } else {
        const promptPreview = highlightPrompt.trim().replace(/\s+/g, " ").slice(0, 100);
        action = `Custom AI edit of ${highlightWordCount} words: "${promptPreview}${highlightPrompt.trim().length > 100 ? "..." : ""}"`;
        requiredCredits = getCustomHighlightPromptCost(highlightWordCount);
      }
    } else {
      action = "Parse university guidelines";
      requiredCredits = OPERATION_TARIFFS.guidelineParse;
    }

    const balance = await getCreditBalance(userId);
    return NextResponse.json({
      operation,
      action,
      requiredCredits,
      currentBalance: balance.creditBalance,
      remainingBalance: Math.max(0, balance.creditBalance - requiredCredits),
    });
  } catch (error) {
    console.error("Credit quote failed:", error);
    return NextResponse.json({ error: "Unable to calculate the operation cost." }, { status: 500 });
  }
}
