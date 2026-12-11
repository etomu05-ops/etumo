import "@google/generative-ai";

declare module "@google/generative-ai" {
  interface GenerationConfig {
    thinkingConfig?: {
      thinkingBudget?: number;
      thinkingLevel?: "minimal" | "low" | "medium" | "high";
    };
  }
}
