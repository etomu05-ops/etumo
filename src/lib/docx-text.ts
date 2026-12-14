import mammoth from "mammoth";

export const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const MAX_DOCX_EXTRACTED_TEXT_BYTES = 1_000_000;

export class DocxTextExtractionError extends Error {}

export async function extractDocxText(buffer: Buffer): Promise<string> {
  if (buffer.subarray(0, 4).toString("binary") !== "PK\u0003\u0004") {
    throw new DocxTextExtractionError("This is not a valid .docx file.");
  }

  let text: string;
  try {
    text = (await mammoth.extractRawText({ buffer })).value.replace(/\u0000/g, "").trim();
  } catch {
    throw new DocxTextExtractionError("Unable to read this Word document. Please upload a valid .docx file.");
  }

  if (!text) {
    throw new DocxTextExtractionError("This Word document contains no readable text.");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_DOCX_EXTRACTED_TEXT_BYTES) {
    throw new DocxTextExtractionError("Extracted Word document text must be 1 MB or smaller.");
  }
  return text;
}

export function isDocxUpload(file: { name: string; type: string }): boolean {
  return file.type === DOCX_MIME_TYPE || file.name.toLowerCase().endsWith(".docx");
}
