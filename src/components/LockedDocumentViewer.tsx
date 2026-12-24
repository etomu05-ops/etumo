"use client";

import React, { useEffect } from "react";

export interface PreviewTiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface PreviewTiptapNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: PreviewTiptapMark[];
  content?: PreviewTiptapNode[];
}

export interface PreviewSectionItem {
  key: string;
  content: string;
  contentJson?: PreviewTiptapNode | null;
}

export interface PreviewDocumentSettings {
  headerText?: string;
  footerText?: string;
}

interface LockedDocumentViewerProps {
  content: string;
  contentJson?: PreviewTiptapNode | null;
  sections?: PreviewSectionItem[];
  documentSettings?: PreviewDocumentSettings | null;
}

type Alignment = "left" | "center" | "right" | "justify";

function isTiptapDoc(value: unknown): value is PreviewTiptapNode {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as PreviewTiptapNode).type === "doc" &&
    Array.isArray((value as PreviewTiptapNode).content)
  );
}

function getTextAlign(value: unknown): Alignment | undefined {
  if (value === "left" || value === "center" || value === "right" || value === "justify") {
    return value;
  }
  return undefined;
}

function getSafeImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function getSafeFontSize(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const raw = String(value).trim();
  const match = raw.match(/^(\d+(?:\.\d+)?)(pt|px)?$/i);
  if (!match) return undefined;
  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric)) return undefined;
  const unit = (match[2] || "pt").toLowerCase();
  const clamped = unit === "px"
    ? Math.max(8, Math.min(48, numeric))
    : Math.max(6, Math.min(36, numeric));
  return `${clamped}${unit}`;
}

function getBlockStyle(attrs?: Record<string, unknown>, fallbackAlign?: Alignment): React.CSSProperties {
  const style: React.CSSProperties = {};
  const textAlign = getTextAlign(attrs?.textAlign) || fallbackAlign;
  if (textAlign) style.textAlign = textAlign;

  if (typeof attrs?.lineSpacing === "number" && Number.isFinite(attrs.lineSpacing)) {
    style.lineHeight = Math.max(0.8, Math.min(3, attrs.lineSpacing));
  }

  if (typeof attrs?.firstLineIndentInches === "number" && Number.isFinite(attrs.firstLineIndentInches)) {
    const clamped = Math.max(0, Math.min(2, attrs.firstLineIndentInches));
    if (clamped > 0) style.textIndent = `${clamped}in`;
  }

  return style;
}

function renderShapeGraphic(shape: string) {
  switch (shape) {
    case "ellipse":
      return <ellipse cx="320" cy="200" rx="260" ry="150" fill="#dcfce7" stroke="#1f2937" strokeWidth="8" />;
    case "line":
      return <line x1="40" y1="200" x2="600" y2="200" stroke="#1f2937" strokeWidth="10" strokeLinecap="round" />;
    case "arrow":
      return (
        <g>
          <line x1="40" y1="200" x2="560" y2="200" stroke="#1f2937" strokeWidth="10" strokeLinecap="round" />
          <polygon points="540,130 620,200 540,270" fill="#1f2937" />
        </g>
      );
    case "rectangle":
    default:
      return <rect x="28" y="28" width="584" height="344" rx="4" fill="#dbeafe" stroke="#1f2937" strokeWidth="8" />;
  }
}

function renderInlineMarks(text: string, marks: PreviewTiptapMark[] | undefined, key: string): React.ReactNode {
  if (!marks || marks.length === 0) return text;

  let element: React.ReactNode = text;
  const textStyle: React.CSSProperties = {};

  for (const mark of marks) {
    if (mark.type === "textStyle" && mark.attrs) {
      if (typeof mark.attrs.fontFamily === "string" && mark.attrs.fontFamily.trim()) {
        textStyle.fontFamily = mark.attrs.fontFamily.trim();
      }
      const fontSize = getSafeFontSize(mark.attrs.fontSize);
      if (fontSize) {
        textStyle.fontSize = fontSize;
      }
    }
  }

  for (const mark of marks) {
    switch (mark.type) {
      case "bold":
        element = <strong>{element}</strong>;
        break;
      case "italic":
        element = <em>{element}</em>;
        break;
      case "underline":
        element = <span className="underline">{element}</span>;
        break;
      case "strike":
        element = <span className="line-through">{element}</span>;
        break;
      case "code":
        element = <code className="font-mono bg-gray-100 px-1 rounded text-[0.9em]">{element}</code>;
        break;
      case "link": {
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        const isSafe = /^(https:\/\/|mailto:|\/)/i.test(href);
        if (isSafe) {
          element = <span className="text-blue-700 underline">{element}</span>;
        }
        break;
      }
      default:
        break;
    }
  }

  if (Object.keys(textStyle).length > 0) {
    return (
      <span key={key} style={textStyle}>
        {element}
      </span>
    );
  }

  return <React.Fragment key={key}>{element}</React.Fragment>;
}

function renderInlineNodes(nodes: PreviewTiptapNode[] | undefined, keyPrefix: string): React.ReactNode {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((child, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (child.type === "text") {
      return renderInlineMarks(child.text || "", child.marks, key);
    }
    if (child.type === "hardBreak") {
      return <br key={key} />;
    }
    if (child.type === "image") {
      const src = getSafeImageUrl(child.attrs?.src);
      if (!src) return null;
      return (
        <img
          key={key}
          src={src}
          alt={typeof child.attrs?.alt === "string" ? child.attrs.alt : "Document image"}
          className="inline-block max-w-full h-auto my-1"
          loading="lazy"
        />
      );
    }
    return null;
  });
}

function renderTiptapBlock(
  node: PreviewTiptapNode,
  key: string,
  inTableCell = false,
): React.ReactNode {
  switch (node.type) {
    case "paragraph": {
      const style = getBlockStyle(node.attrs);
      const hasContent = Array.isArray(node.content) && node.content.length > 0;
      return (
        <p
          key={key}
          style={style}
          className={inTableCell ? "text-sm leading-normal" : "mb-3 text-[15px] leading-[1.6]"}
        >
          {hasContent ? renderInlineNodes(node.content, key) : <span aria-hidden="true">&nbsp;</span>}
        </p>
      );
    }
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level) || 1));
      const style = getBlockStyle(node.attrs);
      const children = renderInlineNodes(node.content, key);
      if (level === 1) {
        return <h1 key={key} style={style} className="text-xl md:text-2xl font-bold mt-2 mb-4 tracking-wide">{children}</h1>;
      }
      if (level === 2) {
        return <h2 key={key} style={style} className="text-lg md:text-xl font-bold mt-5 mb-3">{children}</h2>;
      }
      if (level === 3) {
        return <h3 key={key} style={style} className="text-base md:text-lg font-bold mt-4 mb-2">{children}</h3>;
      }
      if (level === 4) {
        return <h4 key={key} style={style} className="text-sm md:text-base font-bold mt-3 mb-2">{children}</h4>;
      }
      if (level === 5) {
        return <h5 key={key} style={style} className="text-sm font-bold mt-3 mb-1">{children}</h5>;
      }
      return <h6 key={key} style={style} className="text-xs font-bold uppercase tracking-wider mt-3 mb-1">{children}</h6>;
    }
    case "bulletList":
      return (
        <ul key={key} className="list-disc pl-8 mb-3 space-y-1 text-[15px] leading-[1.6]">
          {(node.content || []).map((item, idx) => renderTiptapBlock(item, `${key}-li-${idx}`, inTableCell))}
        </ul>
      );
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      return (
        <ol key={key} start={start} className="list-decimal pl-8 mb-3 space-y-1 text-[15px] leading-[1.6]">
          {(node.content || []).map((item, idx) => renderTiptapBlock(item, `${key}-li-${idx}`, inTableCell))}
        </ol>
      );
    }
    case "listItem":
      return (
        <li key={key}>
          {(node.content || []).map((child, idx) => {
            if (child.type === "paragraph") {
              return (
                <div key={`${key}-p-${idx}`} style={getBlockStyle(child.attrs)}>
                  {renderInlineNodes(child.content, `${key}-p-${idx}`)}
                </div>
              );
            }
            return renderTiptapBlock(child, `${key}-c-${idx}`, inTableCell);
          })}
        </li>
      );
    case "blockquote":
      return (
        <blockquote key={key} className="border-l-4 border-gray-300 pl-4 my-4 italic text-gray-700">
          {(node.content || []).map((child, idx) => renderTiptapBlock(child, `${key}-bq-${idx}`, inTableCell))}
        </blockquote>
      );
    case "codeBlock": {
      const codeText = (node.content || []).map((child) => child.text || "").join("");
      return (
        <pre key={key} className="bg-gray-50 border border-gray-200 rounded p-3 my-3 font-mono text-xs overflow-x-auto whitespace-pre-wrap">
          {codeText}
        </pre>
      );
    }
    case "table": {
      const rows = (node.content || []).filter((child) => child.type === "tableRow");
      if (rows.length === 0) return null;
      return (
        <div key={key} className="my-4 overflow-x-auto">
          <table className="w-full border-collapse border border-gray-300 text-sm">
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={`${key}-r-${rowIndex}`}>
                  {(row.content || [])
                    .filter((cell) => cell.type === "tableCell" || cell.type === "tableHeader")
                    .map((cell, cellIndex) => {
                      const isHeader = cell.type === "tableHeader" || rowIndex === 0;
                      const CellTag = isHeader ? "th" : "td";
                      const cellContent = (cell.content || []).map((child, cIdx) =>
                        renderTiptapBlock(child, `${key}-r-${rowIndex}-c-${cellIndex}-${cIdx}`, true),
                      );
                      return (
                        <CellTag
                          key={`${key}-r-${rowIndex}-c-${cellIndex}`}
                          className={`border border-gray-300 px-2.5 py-2 align-top text-left ${
                            isHeader ? "bg-gray-200 font-bold" : "bg-white"
                          }`}
                        >
                          {cellContent}
                        </CellTag>
                      );
                    })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "image": {
      const src = getSafeImageUrl(node.attrs?.src);
      if (!src) return null;
      const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "Document image";
      return (
        <figure key={key} className="my-4 flex flex-col items-center">
          <img src={src} alt={alt} className="max-w-full h-auto rounded" loading="lazy" />
        </figure>
      );
    }
    case "shape": {
      const shape = typeof node.attrs?.shape === "string" ? node.attrs.shape : "rectangle";
      const pngData = typeof node.attrs?.pngData === "string" && node.attrs.pngData.startsWith("data:image/png;base64,")
        ? node.attrs.pngData
        : null;
      return (
        <div key={key} className="my-4 flex justify-center">
          {pngData ? (
            <img src={pngData} alt={`${shape} diagram shape`} className="h-auto w-72 max-w-full" />
          ) : (
            <svg viewBox="0 0 640 400" className="h-auto w-72 max-w-full" role="img" aria-label={`${shape} diagram shape`}>
              {renderShapeGraphic(shape)}
            </svg>
          )}
        </div>
      );
    }
    case "horizontalRule":
      return <hr key={key} className="my-4 border-t border-gray-400" />;
    default:
      return null;
  }
}

function splitTiptapIntoPages(doc: PreviewTiptapNode): PreviewTiptapNode[][] {
  const pages: PreviewTiptapNode[][] = [];
  let current: PreviewTiptapNode[] = [];

  for (const node of doc.content || []) {
    if (node.type === "pageBreak") {
      if (current.length > 0) {
        pages.push(current);
        current = [];
      }
      continue;
    }
    current.push(node);
  }

  if (current.length > 0) {
    pages.push(current);
  }

  return pages.length > 0 ? pages : [[]];
}

function splitPlainTextIntoPages(content: string): string[] {
  const cleanContent = content
    .replace(/&nbsp;/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<h[1-6][^>]*>/gi, "\n# ")
    .replace(/<\/h[1-6]>/gi, "\n")
    .replace(/<(b|strong)[^>]*>/gi, "**")
    .replace(/<\/(b|strong)>/gi, "**")
    .replace(/<[^>]+>/g, "");

  const lines = cleanContent.split("\n");
  const pages: string[] = [];
  let currentPage: string[] = [];

  const pageBreakTriggers = [
    "DECLARATION", "APPROVAL", "DEDICATION", "ACKNOWLEDGEMENT", "ACKNOWLEDGEMENTS",
    "ABSTRACT", "TABLE OF CONTENTS", "LIST OF TABLES", "LIST OF FIGURES",
    "LIST OF ACRONYMS", "LIST OF ABBREVIATIONS", "PAGE BREAK",
  ];

  for (let i = 0; i < lines.length; i++) {
    const originalLine = lines[i];
    const trimmedLine = originalLine.trim();
    const cleanLineToMatch = originalLine.toUpperCase().replace(/[^A-Z0-9 ]/g, "").trim();

    if (cleanLineToMatch === "PRELIMINARY PAGES" || cleanLineToMatch === "APPENDICES") {
      continue;
    }

    const isInsideTable = trimmedLine.includes("|");
    const isChapterHeading = cleanLineToMatch.startsWith("CHAPTER ") && cleanLineToMatch.length < 60 && !isInsideTable;
    const isTrigger = pageBreakTriggers.includes(cleanLineToMatch) && !isInsideTable;

    if (isTrigger || isChapterHeading) {
      if (currentPage.join("").trim().length > 0) {
        pages.push(currentPage.join("\n"));
      }
      currentPage = [];
      if (cleanLineToMatch !== "PAGE BREAK") {
        currentPage.push(`# ${originalLine.replace(/[*#|]/g, "").trim()}`);
      }
    } else {
      if (trimmedLine.match(/^\|?[:\-\s]+\|[:\-\s|]*$/)) continue;
      if (currentPage.length === 0 && originalLine.trim() === "") continue;
      currentPage.push(originalLine);
    }
  }

  if (currentPage.join("").trim().length > 0) {
    pages.push(currentPage.join("\n"));
  }

  return pages;
}

function formatPlainText(text: string) {
  const normalizedText = text.replace(/\n{3,}/g, "\n\n");

  return normalizedText.split("\n").map((line, idx) => {
    const trimmedLine = line.trim();
    if (!trimmedLine) return <div key={idx} className="h-4" />;

    if (trimmedLine.includes("|") && trimmedLine.length > 3) {
      const cleanRow = trimmedLine.replace(/^\|/, "").replace(/\|$/, "");
      const cols = cleanRow.split("|").map((c) => c.trim());

      if (cols.every((c) => /^[:\- ]+$/.test(c) || c === "")) return null;

      if (cols.length === 2) {
        const lastCol = cols[1];
        const isPageNumber = /^[0-9ivxlc]+$/i.test(lastCol.replace(/[^0-9a-zA-Z]/g, ""));
        const leftText = cols[0].replace(/\*\*/g, "");

        if (isPageNumber && lastCol.length <= 6 && leftText.length > 3) {
          const isMainChapter = leftText.toUpperCase().includes("CHAPTER");
          return (
            <div key={idx} className={`flex items-end mb-2 text-sm md:text-[16px] leading-[2] ${isMainChapter ? "mt-4 font-bold" : ""}`}>
              <span>{leftText}</span>
            </div>
          );
        }
      }

      return (
        <div key={idx} className="flex w-full border-b border-gray-300 bg-white first:border-t first:bg-gray-100 first:font-bold">
          {cols.map((col, i) => (
            <div key={i} className="flex-1 p-2 text-sm border-r border-gray-300 last:border-r-0 flex items-center text-gray-800">
              {col.replace(/\*\*/g, "")}
            </div>
          ))}
        </div>
      );
    }

    if (trimmedLine.startsWith("# ")) {
      return <h1 key={idx} className="text-xl md:text-2xl font-black mt-0 mb-6 md:mb-8 text-center uppercase tracking-widest">{trimmedLine.replace(/^#\s*/, "")}</h1>;
    }
    if (trimmedLine.startsWith("## ")) {
      return <h2 key={idx} className="text-lg md:text-xl font-bold mt-6 md:mt-8 mb-3 md:mb-4 text-center">{trimmedLine.replace(/^##\s*/, "")}</h2>;
    }
    if (trimmedLine.startsWith("### ")) {
      return <h3 key={idx} className="text-base md:text-lg font-bold mt-4 md:mt-6 mb-2 md:mb-3">{trimmedLine.replace(/^###\s*/, "")}</h3>;
    }

    if (trimmedLine.includes("**")) {
      const parts = trimmedLine.split(/(\*\*.*?\*\*)/g);
      return (
        <p key={idx} className="mb-2 text-sm md:text-[16px] leading-[2] text-justify">
          {parts.map((part, i) =>
            part.startsWith("**") && part.endsWith("**")
              ? <strong key={i} className="font-bold">{part.slice(2, -2)}</strong>
              : part,
          )}
        </p>
      );
    }

    if (trimmedLine.startsWith("[") && trimmedLine.endsWith("]")) {
      return <p key={idx} className="mb-2 text-sm md:text-[16px] leading-[2] text-center font-bold text-gray-500">{line}</p>;
    }

    return <p key={idx} className="mb-2 text-sm md:text-[16px] leading-[2] text-justify">{line}</p>;
  });
}

type RenderedPage =
  | { kind: "tiptap"; key: string; nodes: PreviewTiptapNode[] }
  | { kind: "text"; key: string; text: string };

export default function LockedDocumentViewer({
  content,
  contentJson,
  sections,
  documentSettings,
}: LockedDocumentViewerProps) {
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => e.preventDefault();
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && ["p", "c", "a", "s"].includes(e.key.toLowerCase())) {
        e.preventDefault();
      }
    };

    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const pages: RenderedPage[] = [];

  if (sections && sections.length > 0) {
    for (const section of sections) {
      if (isTiptapDoc(section.contentJson)) {
        const sectionPages = splitTiptapIntoPages(section.contentJson);
        sectionPages.forEach((nodes, idx) => {
          pages.push({ kind: "tiptap", key: `${section.key}-t-${idx}`, nodes });
        });
      } else if (section.content && section.content.trim()) {
        const sectionPages = splitPlainTextIntoPages(section.content);
        sectionPages.forEach((text, idx) => {
          pages.push({ kind: "text", key: `${section.key}-p-${idx}`, text });
        });
      }
    }
  } else if (isTiptapDoc(contentJson)) {
    const docPages = splitTiptapIntoPages(contentJson);
    docPages.forEach((nodes, idx) => {
      pages.push({ kind: "tiptap", key: `single-t-${idx}`, nodes });
    });
  } else if (content) {
    const textPages = splitPlainTextIntoPages(content);
    textPages.forEach((text, idx) => {
      pages.push({ kind: "text", key: `single-p-${idx}`, text });
    });
  }

  if (pages.length === 0) {
    return <div className="p-10 text-center text-gray-500 font-mono">Select a chapter to load the preview...</div>;
  }

  const headerText = documentSettings?.headerText?.trim();
  const footerText = documentSettings?.footerText?.trim();

  return (
    <div className="bg-gray-200 py-6 md:py-10 px-2 md:px-10 overflow-y-auto locked-document-viewer select-none flex flex-col gap-6 md:gap-8 items-center min-h-[80vh]">
      {pages.map((page) => (
        <div
          key={page.key}
          className="relative bg-white shadow-xl w-full max-w-[210mm] min-h-[297mm] px-6 py-10 md:px-[25.4mm] md:py-[25.4mm] pointer-events-none flex flex-col"
        >
          {/* Embedded Security Watermark */}
          <div
            className="absolute inset-0 pointer-events-none opacity-[0.05] flex items-center justify-center text-center z-0 overflow-hidden"
            style={{
              backgroundImage: 'url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'400\' height=\'400\'><text x=\'50%\' y=\'50%\' font-family=\'sans-serif\' font-size=\'36\' font-weight=\'900\' fill=\'%23d97706\' text-anchor=\'middle\' transform=\'rotate(-45 200 200)\'>ETOMU.com</text></svg>")',
              backgroundRepeat: "repeat",
            }}
          />

          {headerText && (
            <div className="relative z-10 pb-3 mb-6 border-b border-gray-200 text-xs text-gray-500 text-right font-serif">
              {headerText}
            </div>
          )}

          {/* Page Content */}
          <div className="relative z-10 font-serif text-gray-900 w-full flex-1">
            {page.kind === "tiptap"
              ? page.nodes.map((node, idx) => renderTiptapBlock(node, `${page.key}-b-${idx}`))
              : formatPlainText(page.text)}
          </div>

          {footerText && (
            <div className="relative z-10 pt-3 mt-6 border-t border-gray-200 text-xs text-gray-500 text-center font-serif">
              {footerText}
            </div>
          )}
        </div>
      ))}

      {/* Print security lock */}
      <style
        dangerouslySetInnerHTML={{
          __html: `
        @media print {
          body * { visibility: hidden !important; }
          .locked-document-viewer::after {
            content: "UNAUTHORIZED PRINT ATTEMPT - Please pay to export this document officially on Etomu.com";
            visibility: visible !important;
            display: block;
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            font-size: 20px;
            font-weight: bold;
            color: black;
            text-align: center;
          }
        }
      `,
        }}
      />
    </div>
  );
}
