import type { GenerationConfig } from "@google/generative-ai";

export const GEMINI_REQUEST_TIMEOUT_MS = 60_000;

const GEMINI_THINKING_BUDGETS: Record<string, number> = {
  "gemini-2.5-flash": 1_024,
  "gemini-2.5-pro": 2_048,
};

export function getGeminiThinkingBudget(model: string): number {
  return model.startsWith("gemini-2.5-")
    ? GEMINI_THINKING_BUDGETS[model] ?? 1_024
    : 0;
}

export function getGeminiGenerationConfig(
  model: string,
  generationConfig: Omit<GenerationConfig, "thinkingConfig">,
): GenerationConfig {
  if (model.startsWith("gemini-2.5-")) {
    return {
      ...generationConfig,
      thinkingConfig: {
        thinkingBudget: getGeminiThinkingBudget(model),
      },
    };
  }
  if (model.startsWith("gemini-3")) {
    return {
      ...generationConfig,
      thinkingConfig: { thinkingLevel: "low" },
    };
  }
  return generationConfig;
}
