import type { GuidelinesFormattingRules } from "@/types";

export type StoredFormattingRules = GuidelinesFormattingRules | string;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAlignment(value: unknown): value is NonNullable<GuidelinesFormattingRules["alignment"]> {
  return value === "left" || value === "center" || value === "right" || value === "justify";
}

function displayRuleValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(displayRuleValue).filter(Boolean).join(", ");
  if (isRecord(value)) return Object.entries(value)
    .map(([key, child]) => `${key}: ${displayRuleValue(child)}`)
    .join(", ");
  return "";
}

function parseRuleNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*(?:pt|points?|in|inch|inches|lines?)?$/i);
  return match ? Number(match[1]) : undefined;
}

export function normalizeGuidelinesFormattingRules(value: unknown): GuidelinesFormattingRules {
  if (typeof value === "string") {
    const rule = value.trim().slice(0, 500);
    return rule ? { additionalRules: [rule] } : {};
  }
  if (!isRecord(value)) return {};

  const normalized: GuidelinesFormattingRules = {};
  const additionalRules: string[] = [];
  const addRule = (label: string, rawValue: unknown) => {
    const rule = `${label}: ${displayRuleValue(rawValue)}`.trim().slice(0, 500);
    if (rule !== `${label}:` && additionalRules.length < 50) additionalRules.push(rule);
  };
  const findValue = (keys: string[]) => {
    const key = keys.find((candidate) => value[candidate] !== undefined);
    return key ? { key, value: value[key] } : undefined;
  };

  const family = findValue(["fontFamily", "fontName", "font"]);
  if (family) {
    if (typeof family.value === "string" && family.value.length <= 80 &&
      /^[A-Za-z0-9 ,'-]+$/.test(family.value)) {
      normalized.fontFamily = family.value.trim();
    } else {
      addRule("Font", family.value);
    }
  }

  const numberFields = [
    { keys: ["fontSizePt", "fontSize"], field: "fontSizePt" as const, label: "Font size", min: 6, max: 36 },
    { keys: ["lineSpacing", "spacing"], field: "lineSpacing" as const, label: "Line spacing", min: 0.8, max: 3 },
    {
      keys: ["firstLineIndentInches", "firstLineIndent"],
      field: "firstLineIndentInches" as const,
      label: "First-line indent",
      min: 0,
      max: 2,
    },
  ];
  for (const definition of numberFields) {
    const entry = findValue(definition.keys);
    if (!entry) continue;
    const parsed = definition.field === "lineSpacing" && typeof entry.value === "string"
      ? ({
          single: 1,
          "single-spaced": 1,
          "1.5 lines": 1.5,
          "1.5-spaced": 1.5,
          double: 2,
          "double-spaced": 2,
        }[entry.value.trim().toLowerCase()] ??
        parseRuleNumber(entry.value))
      : parseRuleNumber(entry.value);
    if (parsed !== undefined && parsed >= definition.min && parsed <= definition.max) {
      normalized[definition.field] = parsed;
    } else {
      addRule(definition.label, entry.value);
    }
  }

  const alignment = findValue(["alignment", "textAlignment"]);
  if (alignment) {
    const value = typeof alignment.value === "string" ? alignment.value.trim().toLowerCase() : "";
    const normalizedAlignment = value === "justified" ? "justify" : value === "centre" ? "center" : value;
    if (isAlignment(normalizedAlignment)) normalized.alignment = normalizedAlignment;
    else addRule("Alignment", alignment.value);
  }

  const margins = findValue(["marginsInches", "margins"]);
  if (margins) {
    const normalizedMargins: NonNullable<GuidelinesFormattingRules["marginsInches"]> = {};
    if (isRecord(margins.value)) {
      for (const side of ["top", "right", "bottom", "left"] as const) {
        const amount = margins.value[side];
        const parsed = parseRuleNumber(amount);
        if (parsed !== undefined && parsed >= 0.25 && parsed <= 3) normalizedMargins[side] = parsed;
        else if (amount !== undefined) addRule(`${side} margin`, amount);
      }
      for (const [key, amount] of Object.entries(margins.value)) {
        if (!["top", "right", "bottom", "left"].includes(key)) addRule("Margin", `${key} ${displayRuleValue(amount)}`);
      }
    } else if (typeof margins.value === "string") {
      const allSides = margins.value.trim().match(/^(\d+(?:\.\d+)?)\s*(?:in|inch|inches)?\s*(?:all(?:\s+sides)?(?:\s+around)?|around)$/i);
      const parsed = allSides ? Number(allSides[1]) : undefined;
      if (parsed !== undefined && parsed >= 0.25 && parsed <= 3) {
        normalizedMargins.top = parsed;
        normalizedMargins.right = parsed;
        normalizedMargins.bottom = parsed;
        normalizedMargins.left = parsed;
      } else {
        addRule("Margins", margins.value);
      }
    } else {
      addRule("Margins", margins.value);
    }
    if (Object.keys(normalizedMargins).length) normalized.marginsInches = normalizedMargins;
  }

  const explicitRules = value.additionalRules;
  if (typeof explicitRules === "string") addRule("Formatting", explicitRules);
  else if (Array.isArray(explicitRules)) {
    for (const rule of explicitRules) {
      if (typeof rule === "string" && rule.trim()) {
        if (additionalRules.length < 50) additionalRules.push(rule.trim().slice(0, 500));
      } else {
        addRule("Formatting", rule);
      }
    }
  }

  const knownKeys = new Set([
    "fontFamily", "fontName", "font", "fontSizePt", "fontSize", "lineSpacing", "spacing",
    "firstLineIndentInches", "firstLineIndent", "alignment", "textAlignment", "marginsInches",
    "margins", "additionalRules",
  ]);
  for (const [key, rule] of Object.entries(value)) {
    if (!knownKeys.has(key)) addRule(key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase(), rule);
  }

  if (additionalRules.length) normalized.additionalRules = additionalRules.slice(0, 50);
  return getSafeFormattingRules(normalized) || {};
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
