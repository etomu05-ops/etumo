export const CREDIT_PACKAGES = {
  starter: { name: "Starter", credits: 100, priceUgx: 5_000 },
  standard: { name: "Standard", credits: 300, priceUgx: 12_000 },
  plus: { name: "Plus", credits: 750, priceUgx: 25_000 },
  research: { name: "Research", credits: 2_000, priceUgx: 55_000 },
} as const;

export const OPERATION_TARIFFS = {
  guidelineParse: 5,
  quickHighlightEdit: 2,
  similarityAndAiPolish: 4,
  customHighlightPrompt: 3,
  guidelineComplianceAudit: 8,
  criticalAppraisalAndGapExtraction: 10,
  synthesisMatrix: 15,
  supervisorRevisionPerSection: 10,
  cleanFullDocumentExport: 15,
  cleanSingleSectionExport: 5,
  watermarkedDraftExport: 0,
  originalityPasteEditMin: 10,
  originalityReportScanMin: 15,
  originalityFullDocRevisionMin: 40,
  originalityCleanDocxExport: 20,
} as const;

function requirePositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive whole number.`);
  }
}

export function getQuickHighlightEditCost(wordCount: number): number {
  requirePositiveInteger(wordCount, "Word count");
  if (wordCount > 500) {
    throw new RangeError("Quick highlight edits are limited to 500 words.");
  }
  return OPERATION_TARIFFS.quickHighlightEdit;
}

export function getSimilarityAndAiPolishCost(wordCount: number): number {
  requirePositiveInteger(wordCount, "Word count");
  if (wordCount > 500) {
    throw new RangeError("Similarity and AI polish edits are limited to 500 words.");
  }
  return OPERATION_TARIFFS.similarityAndAiPolish;
}

export function getCustomHighlightPromptCost(wordCount: number): number {
  requirePositiveInteger(wordCount, "Word count");
  if (wordCount > 500) {
    throw new RangeError("Custom highlight prompts are limited to 500 words.");
  }
  return OPERATION_TARIFFS.customHighlightPrompt;
}

export function getSummaryCost(size: { pageCount?: number; wordCount?: number }): number {
  const { pageCount, wordCount } = size;
  if (pageCount === undefined && wordCount === undefined) {
    throw new RangeError("Provide a page count or word count.");
  }
  if (pageCount !== undefined) requirePositiveInteger(pageCount, "Page count");
  if (wordCount !== undefined) requirePositiveInteger(wordCount, "Word count");

  const pageTier = pageCount === undefined ? 0
    : pageCount <= 15 ? 1
      : pageCount <= 40 ? 2
        : pageCount <= 100 ? 3 : 4;
  const wordTier = wordCount === undefined ? 0
    : wordCount <= 7_500 ? 1
      : wordCount <= 20_000 ? 2
        : wordCount <= 50_000 ? 3 : 4;
  const tier = Math.max(pageTier, wordTier);

  if (tier === 0 || tier === 4) {
    throw new RangeError("Document summaries are limited to 100 pages or 50,000 words.");
  }
  return tier === 1 ? 5 : tier === 2 ? 10 : 18;
}

export function getSynthesisMatrixCost(documentCount: number): number {
  if (!Number.isInteger(documentCount) || documentCount < 2 || documentCount > 5) {
    throw new RangeError("Synthesis matrices require 2 to 5 documents.");
  }
  return OPERATION_TARIFFS.synthesisMatrix;
}

export function getSectionGenerationCost(targetWordCount: number): number {
  requirePositiveInteger(targetWordCount, "Target word count");
  if (targetWordCount < 800) return 8;
  if (targetWordCount <= 2_000) return 15;
  if (targetWordCount <= 4_000) return 25;
  throw new RangeError("Section generation is limited to 4,000 target words.");
}

export function getSupervisorRevisionCost(sectionCount: number): number {
  requirePositiveInteger(sectionCount, "Section count");
  return sectionCount * OPERATION_TARIFFS.supervisorRevisionPerSection;
}
