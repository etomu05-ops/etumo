import { CREDIT_PACKAGES } from "@/lib/pricing";

export interface AiUsageLogData {
  provider: "google-gemini";
  model: string;
  promptTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  creditsCharged?: number;
  pricingVersion: string;
}

export const GEMINI_PRICING_VERSION = "gemini-api-standard-usd-v2";
export const AI_USAGE_MARKUP_MULTIPLIER = 3.6;
const DEFAULT_USD_TO_UGX_RATE = 3_700;
const REFERENCE_CREDIT_UGX =
  CREDIT_PACKAGES.research.priceUgx / CREDIT_PACKAGES.research.credits;

const usdPerMillionTokens: Record<string, {
  input: number;
  output: number;
  longContextInput?: number;
  longContextOutput?: number;
}> = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-pro": {
    input: 1.25,
    output: 10,
    longContextInput: 2.5,
    longContextOutput: 15,
  },
};

function readTokenCount(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

export function getUsdToUgxRate(): number {
  const raw = process.env.GEMINI_USD_TO_UGX_RATE;
  const rate = raw === undefined ? DEFAULT_USD_TO_UGX_RATE : Number(raw);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("GEMINI_USD_TO_UGX_RATE must be a positive number.");
  }
  return rate;
}

export function getCreditsForGeminiCost(estimatedCostUsd: number): number {
  if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) {
    throw new RangeError("Gemini cost must be a finite, non-negative amount.");
  }
  if (estimatedCostUsd === 0) return 0;
  const ugxToCharge = estimatedCostUsd * AI_USAGE_MARKUP_MULTIPLIER * getUsdToUgxRate();
  return Math.max(1, Math.ceil(ugxToCharge / REFERENCE_CREDIT_UGX));
}

function estimateCostUsd(
  model: string,
  promptTokens: number | null,
  outputTokens: number | null,
  thinkingTokens: number | null,
): number | null {
  const rates = usdPerMillionTokens[model];
  if (!rates || promptTokens === null || outputTokens === null || thinkingTokens === null) return null;

  const isLongContext = model === "gemini-2.5-pro" && promptTokens > 200_000;
  const inputRate = isLongContext ? rates.longContextInput : rates.input;
  const outputRate = isLongContext ? rates.longContextOutput : rates.output;
  if (inputRate === undefined || outputRate === undefined) return null;

  const billableOutputTokens = outputTokens + thinkingTokens;
  return Number(((promptTokens * inputRate + billableOutputTokens * outputRate) / 1_000_000).toFixed(8));
}

export function getGeminiCreditsForTokenCounts(
  model: string,
  promptTokens: number,
  outputTokens: number,
  thinkingTokens: number,
): number {
  const counts = [promptTokens, outputTokens, thinkingTokens];
  if (!counts.every((count) => Number.isSafeInteger(count) && count >= 0)) {
    throw new RangeError("Gemini token counts must be non-negative whole numbers.");
  }
  const estimatedCostUsd = estimateCostUsd(model, promptTokens, outputTokens, thinkingTokens);
  if (estimatedCostUsd === null) {
    throw new Error(`Cannot estimate Gemini token budget for model "${model}".`);
  }
  return getCreditsForGeminiCost(estimatedCostUsd);
}

export function getGeminiUsageLog(model: string, usageMetadata: unknown): AiUsageLogData {
  const usage =
    typeof usageMetadata === "object" && usageMetadata !== null
      ? usageMetadata as Record<string, unknown>
      : {};
  const promptTokens = readTokenCount(usage.promptTokenCount);
  const outputTokens = readTokenCount(usage.candidatesTokenCount);
  const thinkingTokens = readTokenCount(usage.thoughtsTokenCount) ?? 0;
  const reportedTotalTokens = readTokenCount(usage.totalTokenCount);
  const totalTokens = reportedTotalTokens ??
    (promptTokens !== null && outputTokens !== null ? promptTokens + outputTokens + thinkingTokens : null);
  const estimatedCostUsd = estimateCostUsd(model, promptTokens, outputTokens, thinkingTokens);
  if (estimatedCostUsd === null) {
    throw new Error(
      `Cannot bill Gemini usage for model "${model}": the model pricing or provider token metadata is unavailable.`,
    );
  }
  const creditsCharged = getCreditsForGeminiCost(estimatedCostUsd);
  if (creditsCharged < 1) {
    throw new Error("Cannot bill Gemini usage without a positive token-based credit charge.");
  }

  return {
    provider: "google-gemini",
    model,
    promptTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    estimatedCostUsd,
    creditsCharged,
    pricingVersion: GEMINI_PRICING_VERSION,
  };
}

export function combineGeminiUsageLogs(logs: AiUsageLogData[]): AiUsageLogData {
  if (logs.length === 0) {
    throw new Error("Cannot bill an AI operation without successful Gemini usage metadata.");
  }
  const estimatedCostUsd = logs.reduce((total, log) => total + (log.estimatedCostUsd ?? 0), 0);
  const creditsCharged = getCreditsForGeminiCost(estimatedCostUsd);
  if (creditsCharged < 1) {
    throw new Error("Cannot bill Gemini usage without a positive token-based credit charge.");
  }
  const sumTokens = (key: "promptTokens" | "outputTokens" | "thinkingTokens" | "totalTokens") =>
    logs.every((log) => log[key] !== null)
      ? logs.reduce((total, log) => total + (log[key] ?? 0), 0)
      : null;

  return {
    provider: "google-gemini",
    model: Array.from(new Set(logs.map((log) => log.model))).join(","),
    promptTokens: sumTokens("promptTokens"),
    outputTokens: sumTokens("outputTokens"),
    thinkingTokens: sumTokens("thinkingTokens"),
    totalTokens: sumTokens("totalTokens"),
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(8)),
    creditsCharged,
    pricingVersion: GEMINI_PRICING_VERSION,
  };
}
