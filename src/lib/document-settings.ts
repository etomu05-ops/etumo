export interface DocumentSettings {
  headerText: string;
  footerText: string;
  showPageNumbers: boolean;
  pageNumberStart: number;
}

export const DEFAULT_DOCUMENT_SETTINGS: DocumentSettings = {
  headerText: "",
  footerText: "",
  showPageNumbers: true,
  pageNumberStart: 1,
};

export function parseDocumentSettings(value: unknown): DocumentSettings | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const settings = value as Record<string, unknown>;
  if (
    typeof settings.headerText !== "string" ||
    settings.headerText.length > 160 ||
    typeof settings.footerText !== "string" ||
    settings.footerText.length > 160 ||
    typeof settings.showPageNumbers !== "boolean" ||
    !Number.isSafeInteger(settings.pageNumberStart) ||
    (settings.pageNumberStart as number) < 1 ||
    (settings.pageNumberStart as number) > 999
  ) {
    return null;
  }
  return {
    headerText: settings.headerText.trim(),
    footerText: settings.footerText.trim(),
    showPageNumbers: settings.showPageNumbers,
    pageNumberStart: settings.pageNumberStart as number,
  };
}

export function normalizeDocumentSettings(value: unknown): DocumentSettings {
  return parseDocumentSettings(value) || { ...DEFAULT_DOCUMENT_SETTINGS };
}
