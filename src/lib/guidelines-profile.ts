import type { GuidelinesFormattingRules } from "@/types";

export type StoredFormattingRules = GuidelinesFormattingRules | string;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAlignment(value: unknown): value is NonNullable<GuidelinesFormattingRules["alignment"]> {
  return value === "left" || value === "center" || value === "right" || value === "justify";
}

export function getSafeFormattingRules(value: unknown): GuidelinesFormattingRules | null {
  if (!isRecord(value)) return null;
  const { fontFamily, fontSizePt, lineSpacing, alignment, firstLineIndentInches, marginsInches, additionalRules } = value;
  if (
    (fontFamily !== undefined &&
      (typeof fontFamily !== "string" || fontFamily.length > 80 || !/^[A-Za-z0-9 ,'-]+$/.test(fontFamily))) ||
    (fontSizePt !== undefined &&
      (typeof fontSizePt !== "number" || !Number.isFinite(fontSizePt) || fontSizePt < 6 || fontSizePt > 36)) ||
    (lineSpacing !== undefined &&
      (typeof lineSpacing !== "number" || !Number.isFinite(lineSpacing) || lineSpacing < 0.8 || lineSpacing > 3)) ||
    (alignment !== undefined && !isAlignment(alignment)) ||
    (firstLineIndentInches !== undefined &&
      (typeof firstLineIndentInches !== "number" || !Number.isFinite(firstLineIndentInches) ||
        firstLineIndentInches < 0 || firstLineIndentInches > 2)) ||
    (marginsInches !== undefined &&
      (!isRecord(marginsInches) ||
        Object.entries(marginsInches).some(([side, amount]) =>
          !["top", "right", "bottom", "left"].includes(side) ||
          typeof amount !== "number" || !Number.isFinite(amount) || amount < 0.25 || amount > 3
        ))) ||
    (additionalRules !== undefined &&
      (!Array.isArray(additionalRules) || additionalRules.length > 50 ||
        !additionalRules.every((rule) => typeof rule === "string" && rule.trim().length > 0 && rule.length <= 500)))
  ) {
    return null;
  }

  const margins: GuidelinesFormattingRules["marginsInches"] = {};
  if (isRecord(marginsInches)) {
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const amount = marginsInches[side];
      if (typeof amount === "number") margins[side] = amount;
    }
  }
  return {
    ...(typeof fontFamily === "string" && { fontFamily }),
    ...(typeof fontSizePt === "number" && { fontSizePt }),
    ...(typeof lineSpacing === "number" && { lineSpacing }),
    ...(isAlignment(alignment) && { alignment }),
    ...(typeof firstLineIndentInches === "number" && { firstLineIndentInches }),
    ...(Object.keys(margins).length > 0 && { marginsInches: margins }),
    ...(Array.isArray(additionalRules) && { additionalRules }),
  };
}

export function getFormattingSummary(rules: StoredFormattingRules): string {
  if (typeof rules === "string") return rules;
  return [
    rules.fontFamily && `Font: ${rules.fontFamily}`,
    rules.fontSizePt && `Size: ${rules.fontSizePt} pt`,
    rules.lineSpacing && `Line spacing: ${rules.lineSpacing}`,
    rules.alignment && `Alignment: ${rules.alignment}`,
    rules.firstLineIndentInches !== undefined && `First-line indent: ${rules.firstLineIndentInches} in`,
    rules.marginsInches && `Margins: ${JSON.stringify(rules.marginsInches)} in`,
    ...(rules.additionalRules || []),
  ].filter((rule): rule is string => typeof rule === "string").join("; ");
}

export function getFormattingPrompt(rules: StoredFormattingRules): string {
  return typeof rules === "string" ? rules : JSON.stringify(rules);
}
