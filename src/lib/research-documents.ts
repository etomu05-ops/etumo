import { DOCX_MIME_TYPE, DocxTextExtractionError, extractDocxText } from "@/lib/docx-text";

const pdfParse = require("pdf-parse") as (
  buffer: Buffer
) => Promise<{ numpages: number; text: string }>;

export class ResearchDocumentValidationError extends Error {}

export const MAX_RESEARCH_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_TEXT_BYTES = 1_000_000;
export const MAX_RESEARCH_DOCUMENT_WORDS = 50_000;

export interface ParsedResearchDocument {
  text: string;
  pageCount: number;
  wordCount: number;
}

export async function parseResearchDocument(
  buffer: Buffer,
  mimeType: string,
): Promise<ParsedResearchDocument> {
  let text: string;
  let pageCount: number;

  if (mimeType === "application/pdf") {
    if (buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new ResearchDocumentValidationError("The uploaded file is not a valid PDF.");
    }
    let parsed: { numpages: number; text: string };
    try {
      parsed = await pdfParse(buffer);
    } catch {
      throw new ResearchDocumentValidationError("Unable to extract text from this PDF. Please use a valid, text-readable PDF.");
    }
    text = parsed.text;
    pageCount = parsed.numpages;
  } else if (mimeType === "text/plain") {
    if (buffer.includes(0)) throw new ResearchDocumentValidationError("Text files cannot contain binary data.");
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw new ResearchDocumentValidationError("Text documents must use UTF-8 encoding.");
    }
    if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
      throw new ResearchDocumentValidationError("Text files contain unsupported control characters.");
    }
    pageCount = Math.max(1, Math.ceil(text.length / 3_000));
  } else if (mimeType === DOCX_MIME_TYPE) {
    try {
      text = await extractDocxText(buffer);
    } catch (error) {
      if (error instanceof DocxTextExtractionError) {
        throw new ResearchDocumentValidationError(error.message);
      }
      throw error;
    }
    pageCount = Math.max(1, Math.ceil(text.length / 3_000));
  } else {
    throw new ResearchDocumentValidationError("Only PDF, DOCX, and UTF-8 plain text documents are supported.");
  }

  text = text.replace(/\u0000/g, "").trim();
  if (Buffer.byteLength(text, "utf8") > MAX_EXTRACTED_TEXT_BYTES) {
    throw new ResearchDocumentValidationError("Extracted document text must be 1 MB or smaller.");
  }
  const wordCount = text ? text.split(/\s+/).length : 0;
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 100) {
    throw new ResearchDocumentValidationError("Research documents must contain no more than 100 pages.");
  }
  if (!wordCount || wordCount > MAX_RESEARCH_DOCUMENT_WORDS) {
    throw new ResearchDocumentValidationError("Documents must contain between 1 and 50,000 extractable words.");
  }
  return { text, pageCount, wordCount };
}

