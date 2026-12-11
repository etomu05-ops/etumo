export interface EditorJsonNode {
  type: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | null>;
  marks?: Array<{ type: string }>;
  content?: EditorJsonNode[];
}

function inlineTextNodes(text: string): EditorJsonNode[] {
  const nodes: EditorJsonNode[] = [];
  const tokens = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  for (const token of tokens) {
    if (!token) continue;
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push({ type: "text", text: token.slice(2, -2), marks: [{ type: "bold" }] });
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "italic" }] });
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "code" }] });
    } else {
      nodes.push({ type: "text", text: token });
    }
  }
  return nodes;
}

export function plainTextToEditorDocument(text: string): EditorJsonNode {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const content: EditorJsonNode[] = [];
  let paragraphLines: string[] = [];
  const flushParagraph = () => {
    const paragraph = paragraphLines.join("\n").trim();
    paragraphLines = [];
    if (!paragraph) return;

    const heading = /^(#{1,3})\s+([\s\S]*)$/.exec(paragraph);
    const headingLines = (heading ? heading[2] : paragraph).split("\n");
    const children = headingLines.flatMap((line, index): EditorJsonNode[] => [
      ...(index > 0 ? [{ type: "hardBreak" }] : []),
      ...inlineTextNodes(line),
    ]);
    content.push(heading
      ? { type: "heading", attrs: { level: heading[1].length }, content: children }
      : { type: "paragraph", content: children });
  };
  const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
  const tableCells = (line: string) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
  const isTableSeparator = (line: string) =>
    tableCells(line).every((cell) => /^:?-{3,}:?$/.test(cell));

  for (let index = 0; index < lines.length;) {
    if (!lines[index].trim()) {
      flushParagraph();
      index += 1;
      continue;
    }

    if (isTableRow(lines[index]) && index + 1 < lines.length && isTableRow(lines[index + 1])) {
      flushParagraph();
      const rows: string[][] = [];
      while (index < lines.length && isTableRow(lines[index])) {
        const cells = tableCells(lines[index]);
        if (!isTableSeparator(lines[index])) rows.push(cells);
        index += 1;
      }
      const width = Math.max(0, ...rows.map((row) => row.length));
      content.push({
        type: "table",
        content: rows.map((row, rowIndex) => ({
          type: "tableRow",
          content: Array.from({ length: width }, (_, cellIndex) => ({
            type: rowIndex === 0 ? "tableHeader" : "tableCell",
            content: [{
              type: "paragraph",
              content: inlineTextNodes(row[cellIndex] || ""),
            }],
          })),
        })),
      });
      continue;
    }

    const unorderedItem = /^\s*[-*+]\s+(.+)$/.exec(lines[index]);
    const orderedItem = /^\s*(\d+)[.)]\s+(.+)$/.exec(lines[index]);
    if (unorderedItem || orderedItem) {
      flushParagraph();
      const ordered = Boolean(orderedItem);
      const listItems: EditorJsonNode[] = [];
      while (index < lines.length) {
        const item = ordered
          ? /^\s*(\d+)[.)]\s+(.+)$/.exec(lines[index])
          : /^\s*[-*+]\s+(.+)$/.exec(lines[index]);
        if (!item) break;
        listItems.push({
          type: "listItem",
          content: [{ type: "paragraph", content: inlineTextNodes(item[ordered ? 2 : 1]) }],
        });
        index += 1;
      }
      content.push({
        type: ordered ? "orderedList" : "bulletList",
        ...(ordered && orderedItem && Number(orderedItem[1]) !== 1 && {
          attrs: { start: Number(orderedItem[1]) },
        }),
        content: listItems,
      });
      continue;
    }

    paragraphLines.push(lines[index]);
    index += 1;
  }
  flushParagraph();
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
