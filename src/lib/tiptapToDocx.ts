import * as docx from "docx";
import type { GuidelinesFormattingRules } from "@/types";

interface TiptapNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: TiptapNode[];
}

interface TiptapToDocxOptions {
  formatting?: GuidelinesFormattingRules;
}

export class TiptapDocxConversionError extends Error {}

export function getDocxDefaultStyles(formatting: GuidelinesFormattingRules) {
  const run = {
    ...(formatting.fontFamily && { font: formatting.fontFamily }),
    ...(formatting.fontSizePt !== undefined && { size: Math.round(formatting.fontSizePt * 2) }),
  };
  const paragraph = formatting.lineSpacing !== undefined
    ? { spacing: { line: Math.round(formatting.lineSpacing * 240) } }
    : {};
  if (!Object.keys(run).length && !Object.keys(paragraph).length) return undefined;
  return { default: { document: { run, paragraph } } };
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const allowedImageHosts = new Set(["firebasestorage.googleapis.com", "storage.googleapis.com"]);

function isNode(value: unknown): value is TiptapNode {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    typeof (value as TiptapNode).type === "string";
}

function getAlignment(value: unknown): (typeof docx.AlignmentType)[keyof typeof docx.AlignmentType] | undefined {
  if (value === "left") return docx.AlignmentType.LEFT;
  if (value === "center") return docx.AlignmentType.CENTER;
  if (value === "right") return docx.AlignmentType.RIGHT;
  if (value === "justify") return docx.AlignmentType.JUSTIFIED;
  return undefined;
}

function imageUrl(value: unknown): URL {
  if (typeof value !== "string") throw new TiptapDocxConversionError("The document contains an invalid image URL.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TiptapDocxConversionError("The document contains an invalid image URL.");
  }
  if (
    url.protocol !== "https:" ||
    !allowedImageHosts.has(url.hostname.toLowerCase()) ||
    url.username ||
    url.password
  ) {
    throw new TiptapDocxConversionError("DOCX export only embeds images hosted by Firebase Storage.");
  }
  return url;
}

async function loadImage(src: unknown): Promise<{ data: Buffer; type: "png" | "jpg" | "gif" | "bmp" }> {
  const url = imageUrl(src);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8_000) });
  if (!response.ok || !response.body) throw new TiptapDocxConversionError("Unable to load an image for DOCX export.");
  const contentType = response.headers.get("content-type")?.split(";")[0].toLowerCase();
  const type = contentType === "image/png" ? "png"
    : contentType === "image/jpeg" ? "jpg"
      : contentType === "image/gif" ? "gif"
        : contentType === "image/bmp" ? "bmp"
          : null;
  if (!type) throw new TiptapDocxConversionError("DOCX export supports PNG, JPEG, GIF, or BMP images from Firebase Storage.");
  const length = Number(response.headers.get("content-length") || 0);
  if (length > MAX_IMAGE_BYTES) throw new TiptapDocxConversionError("Images in DOCX exports must be 5 MB or smaller.");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new TiptapDocxConversionError("Images in DOCX exports must be 5 MB or smaller.");
    }
    chunks.push(value);
  }
  const data = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return { data, type };
}

async function createImageRun(node: TiptapNode): Promise<docx.ImageRun> {
  const image = await loadImage(node.attrs?.src);
  const width = typeof node.attrs?.width === "number" &&
    Number.isFinite(node.attrs.width) && node.attrs.width >= 10 && node.attrs.width <= 2_000
    ? node.attrs.width
    : 540;
  const height = typeof node.attrs?.height === "number" &&
    Number.isFinite(node.attrs.height) && node.attrs.height >= 10 && node.attrs.height <= 2_000
    ? node.attrs.height
    : 360;
  const scale = Math.min(1, 540 / width, 720 / height);
  return new docx.ImageRun({
    data: image.data,
    transformation: { width: Math.round(width * scale), height: Math.round(height * scale) },
    altText: {
      title: typeof node.attrs?.title === "string" ? node.attrs.title : "Research document image",
      description: typeof node.attrs?.alt === "string" ? node.attrs.alt : "Research document image",
      name: "research-image",
    },
  });
}

function createShapeRun(node: TiptapNode): docx.ImageRun {
  const shape = node.attrs?.shape;
  const pngData = node.attrs?.pngData;
  if (
    !["rectangle", "ellipse", "line", "arrow"].includes(String(shape)) ||
    typeof pngData !== "string" ||
    pngData.length > 200_000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(pngData)
  ) {
    throw new TiptapDocxConversionError("Save the shape again before exporting this document.");
  }
  const data = Buffer.from(pngData, "base64");
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (
    data.length < 24 ||
    !data.subarray(0, 8).equals(signature) ||
    data.readUInt32BE(16) !== 640 ||
    data.readUInt32BE(20) !== 400
  ) {
    throw new TiptapDocxConversionError("The saved shape image is invalid.");
  }
  return new docx.ImageRun({
    data,
    transformation: { width: 360, height: 225 },
    altText: {
      title: `${shape} shape`,
      description: `${shape} inserted in the research editor`,
      name: "research-shape",
    },
  });
}

function createTextRun(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
  parent: TiptapNode,
): docx.ParagraphChild[] {
  if (typeof node.text !== "string") return [];
  const marks = node.marks || [];
  const textStyle = marks.find((mark) => mark.type === "textStyle")?.attrs || {};
  const link = marks.find((mark) => mark.type === "link")?.attrs?.href;
  if (textStyle.fontFamily !== undefined &&
    (typeof textStyle.fontFamily !== "string" ||
      textStyle.fontFamily.length > 80 ||
      !/^[A-Za-z0-9 ,'-]+$/.test(textStyle.fontFamily))) {
    throw new TiptapDocxConversionError("The saved editor font family is invalid.");
  }
  if (textStyle.fontSize !== undefined &&
    (typeof textStyle.fontSize !== "string" ||
      !/^\d{1,2}(?:\.\d{1,2})?pt$/.test(textStyle.fontSize) ||
      Number.parseFloat(textStyle.fontSize) < 6 ||
      Number.parseFloat(textStyle.fontSize) > 36)) {
    throw new TiptapDocxConversionError("The saved editor font size is invalid.");
  }
  const fontFamily = typeof textStyle.fontFamily === "string"
    ? textStyle.fontFamily
    : formatting.fontFamily;
  const fontSize = typeof textStyle.fontSize === "string" && /^\d{1,2}(?:\.\d{1,2})?pt$/.test(textStyle.fontSize)
    ? Math.round(Number.parseFloat(textStyle.fontSize) * 2)
    : formatting.fontSizePt === undefined ? undefined : Math.round(formatting.fontSizePt * 2);
  const run = new docx.TextRun({
    text: node.text,
    font: fontFamily,
    size: fontSize,
    bold: marks.some((mark) => mark.type === "bold"),
    italics: marks.some((mark) => mark.type === "italic"),
    strike: marks.some((mark) => mark.type === "strike"),
    underline: marks.some((mark) => mark.type === "underline") ? {} : undefined,
    ...(marks.some((mark) => mark.type === "code") && { font: "Courier New" }),
  });
  if (typeof link === "string" && /^(https:\/\/|mailto:|\/)/i.test(link)) {
    return [new docx.ExternalHyperlink({ link, children: [run] })];
  }
  return [run];
}

async function inlineChildren(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
): Promise<docx.ParagraphChild[]> {
  const output: docx.ParagraphChild[] = [];
  for (const child of node.content || []) {
    if (child.type === "text") {
      output.push(...createTextRun(child, formatting, node));
    } else if (child.type === "hardBreak") {
      output.push(new docx.TextRun({ break: 1 }));
    } else if (child.type === "image") {
      output.push(await createImageRun(child));
    } else {
      throw new TiptapDocxConversionError(`Unsupported inline editor node: ${child.type}.`);
    }
  }
  return output;
}

function paragraphOptions(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
  children: docx.ParagraphChild[],
  extra: Partial<docx.IParagraphOptions> = {},
): docx.IParagraphOptions {
  const alignment = getAlignment(node.attrs?.textAlign) || getAlignment(formatting.alignment);
  const lineSpacing = typeof node.attrs?.lineSpacing === "number"
    ? node.attrs.lineSpacing
    : formatting.lineSpacing;
  const indentInches = typeof node.attrs?.firstLineIndentInches === "number"
    ? node.attrs.firstLineIndentInches
    : formatting.firstLineIndentInches;
  if (lineSpacing !== undefined && (!Number.isFinite(lineSpacing) || lineSpacing < 0.8 || lineSpacing > 3)) {
    throw new TiptapDocxConversionError("The saved editor line spacing is invalid.");
  }
  if (indentInches !== undefined &&
    (!Number.isFinite(indentInches) || indentInches < 0 || indentInches > 2)) {
    throw new TiptapDocxConversionError("The saved editor paragraph indentation is invalid.");
  }
  return {
    children,
    ...(lineSpacing !== undefined && { spacing: { line: Math.round(lineSpacing * 240) } }),
    ...(alignment && { alignment }),
    ...(indentInches !== undefined && { indent: { firstLine: Math.round(indentInches * 1440) } }),
    ...extra,
  };
}

async function paragraph(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
  extra: Partial<docx.IParagraphOptions> = {},
): Promise<docx.Paragraph> {
  return new docx.Paragraph(paragraphOptions(node, formatting, await inlineChildren(node, formatting), extra));
}

async function tableFromNode(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
): Promise<docx.Table> {
  const rowNodes = (node.content || []).filter((child) => child.type === "tableRow");
  const columnCount = Math.max(1, Math.min(12, rowNodes.reduce((maximum, row) =>
    Math.max(maximum, (row.content || []).filter((cell) =>
      cell.type === "tableCell" || cell.type === "tableHeader"
    ).length), 0
  )));
  const rows = await Promise.all(rowNodes.map(async (row, rowIndex) => {
    const cellNodes = (row.content || []).filter((cell) => cell.type === "tableCell" || cell.type === "tableHeader");
    const cells = await Promise.all(Array.from({ length: columnCount }, async (_, cellIndex) => {
      const cellNode = cellNodes[cellIndex];
      const isHeader = cellNode?.type === "tableHeader" || rowIndex === 0;
      const cellParagraphs = cellNode
        ? await Promise.all((cellNode.content || []).filter((child) =>
            child.type === "paragraph" || child.type === "heading"
          ).map((child) => {
            const alignment = getAlignment(child.attrs?.textAlign) || getAlignment(formatting.alignment);
            const cellLineSpacing = typeof child.attrs?.lineSpacing === "number"
              ? child.attrs.lineSpacing
              : formatting.lineSpacing;
            return paragraph(child, formatting, {
              ...(alignment && { alignment }),
              spacing: {
                after: 0,
                ...(cellLineSpacing !== undefined && {
                  line: Math.round(cellLineSpacing * 240),
                }),
              },
            });
          }))
        : [];
      return new docx.TableCell({
        ...(isHeader && {
          shading: { fill: "E5E7EB", type: docx.ShadingType.CLEAR, color: "auto" },
        }),
        margins: { top: 80, bottom: 80, left: 100, right: 100 },
        children: cellParagraphs.length ? cellParagraphs : [new docx.Paragraph("")],
      });
    }));
    return new docx.TableRow({ children: cells });
  }));
  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    rows,
  });
}

async function nodeToBlocks(
  node: TiptapNode,
  formatting: GuidelinesFormattingRules,
  list?: { type: "bullet" | "ordered"; level: number; index: number },
): Promise<Array<docx.Paragraph | docx.Table>> {
  switch (node.type) {
    case "doc":
      return Promise.all((node.content || []).map((child) => nodeToBlocks(child, formatting))).then((blocks) => blocks.flat());
    case "paragraph": {
      const children = await inlineChildren(node, formatting);
      if (list?.type === "ordered") children.unshift(new docx.TextRun({ text: `${list.index}. ` }));
      const listOptions: Partial<docx.IParagraphOptions> = list?.type === "bullet"
        ? { bullet: { level: Math.min(list.level, 8) }, indent: { left: 720 * (list.level + 1) } }
        : list?.type === "ordered"
          ? { indent: { left: 720 * (list.level + 1) } }
          : {};
      return [new docx.Paragraph(paragraphOptions(node, formatting, children, listOptions))];
    }
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level) || 1));
      const heading = [
        docx.HeadingLevel.HEADING_1,
        docx.HeadingLevel.HEADING_2,
        docx.HeadingLevel.HEADING_3,
        docx.HeadingLevel.HEADING_4,
        docx.HeadingLevel.HEADING_5,
        docx.HeadingLevel.HEADING_6,
      ][level - 1];
      return [await paragraph(node, formatting, {
        heading,
        alignment: getAlignment(node.attrs?.textAlign) || getAlignment(formatting.alignment),
      })];
    }
    case "blockquote": {
      const blocks: Array<docx.Paragraph | docx.Table> = [];
      for (const child of node.content || []) {
        if (child.type === "paragraph" || child.type === "heading") {
          blocks.push(await paragraph(child, formatting, { indent: { left: 720 } }));
        } else {
          blocks.push(...await nodeToBlocks(child, formatting));
        }
      }
      return blocks;
    }
    case "codeBlock": {
      const text = (node.content || []).map((child) => child.text || "").join("");
      return [new docx.Paragraph({
        children: [new docx.TextRun({
          text,
          font: "Courier New",
          ...(formatting.fontSizePt !== undefined && { size: Math.round(formatting.fontSizePt * 2) }),
        })],
        ...(formatting.lineSpacing !== undefined && {
          spacing: { line: Math.round(formatting.lineSpacing * 240) },
        }),
      })];
    }
    case "bulletList":
    case "orderedList": {
      const type = node.type === "bulletList" ? "bullet" : "ordered";
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      const blocks: Array<docx.Paragraph | docx.Table> = [];
      let index = 0;
      for (const item of node.content || []) {
        if (item.type !== "listItem") continue;
        index += 1;
        for (const child of item.content || []) {
          if (child.type === "paragraph") {
            blocks.push(...await nodeToBlocks(child, formatting, {
              type,
              level: list ? list.level + 1 : 0,
              index: start + index - 1,
            }));
          } else {
            blocks.push(...await nodeToBlocks(child, formatting, { type, level: list ? list.level + 1 : 0, index }));
          }
        }
      }
      return blocks;
    }
    case "table":
      return (node.content || []).some((child) => child.type === "tableRow")
        ? [await tableFromNode(node, formatting)]
        : [];
    case "image": {
      return [new docx.Paragraph({
        children: [await createImageRun(node)],
        alignment: docx.AlignmentType.CENTER,
      })];
    }
    case "shape":
      return [new docx.Paragraph({
        children: [createShapeRun(node)],
        alignment: docx.AlignmentType.CENTER,
      })];
    case "pageBreak":
      return [new docx.Paragraph({ text: "", pageBreakBefore: true })];
    case "horizontalRule":
      return [new docx.Paragraph({ text: "________________________________________" })];
    default:
      throw new TiptapDocxConversionError(`Unsupported editor node: ${node.type}.`);
  }
}

export async function tiptapToDocx(
  value: unknown,
  options: TiptapToDocxOptions = {},
): Promise<Array<docx.Paragraph | docx.Table>> {
  if (!isNode(value) || value.type !== "doc" || !Array.isArray(value.content)) {
    throw new TiptapDocxConversionError("Saved editor content is not a valid Tiptap document.");
  }
  const formatting = options.formatting || {};
  return nodeToBlocks(value, formatting);
}
