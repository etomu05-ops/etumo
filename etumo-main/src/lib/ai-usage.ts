export interface AiUsageLogData {
  provider: "google-gemini";
  model: string;
  promptTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  pricingVersion: string;
}

export const GEMINI_PRICING_VERSION = "gemini-api-standard-usd-v1";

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

export function getGeminiUsageLog(model: string, usageMetadata: unknown): AiUsageLogData {
  const usage =
    typeof usageMetadata === "object" && usageMetadata !== null
      ? usageMetadata as Record<string, unknown>
      : {};
  const promptTokens = readTokenCount(usage.promptTokenCount);
  const outputTokens = readTokenCount(usage.candidatesTokenCount);
  const thinkingTokens = readTokenCount(usage.thoughtsTokenCount);
  const totalTokens = readTokenCount(usage.totalTokenCount);

  return {
    provider: "google-gemini",
    model,
    promptTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    estimatedCostUsd: estimateCostUsd(model, promptTokens, outputTokens, thinkingTokens),
    pricingVersion: GEMINI_PRICING_VERSION,
  };
}
