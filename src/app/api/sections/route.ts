import { createHash } from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { normalizeDocumentSettings, parseDocumentSettings } from "@/lib/document-settings";

export const dynamic = "force-dynamic";

interface EditorNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: EditorNode[];
}

class InvalidEditorContentError extends Error {}

const allowedNodeTypes = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "blockquote",
  "horizontalRule",
  "hardBreak",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  "image",
  "shape",
  "pageBreak",
]);
const allowedMarkTypes = new Set(["bold", "italic", "strike", "underline", "code", "link", "textStyle"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeEditorNode(
  value: unknown,
  state: { count: number },
  depth = 0
): EditorNode {
  if (
    !isRecord(value) ||
    typeof value.type !== "string" ||
    !allowedNodeTypes.has(value.type) ||
    (depth > 0 && value.type === "doc") ||
    depth > 30 ||
    ++state.count > 10_000
  ) {
    throw new InvalidEditorContentError("The editor document contains an unsupported or oversized node.");
  }

  const node: EditorNode = { type: value.type };
  if (value.type === "text") {
    if (
      typeof value.text !== "string" ||
      value.text.length > 500_000 ||
      value.content !== undefined
    ) {
      throw new InvalidEditorContentError("Editor text is invalid or too large.");
    }
    node.text = value.text;
  } else if (value.text !== undefined) {
    throw new InvalidEditorContentError("Only text nodes may contain text.");
  }

  if ((value.type === "image" || value.type === "shape") && value.attrs === undefined) {
    throw new InvalidEditorContentError("Images and shapes require valid attributes.");
  }
  if (value.attrs !== undefined) {
    if (!isRecord(value.attrs)) {
      throw new InvalidEditorContentError("Editor node attributes are invalid.");
    }
    if (value.type === "heading") {
      const level = value.attrs.level;
      if (level !== 1 && level !== 2 && level !== 3) {
        throw new InvalidEditorContentError("Heading levels must be between 1 and 3.");
      }
      const textAlign = value.attrs.textAlign;
      if (textAlign != null && !["left", "center", "right", "justify"].includes(String(textAlign))) {
        throw new InvalidEditorContentError("Text alignment is invalid.");
      }
      const lineSpacing = value.attrs.lineSpacing;
      const firstLineIndentInches = value.attrs.firstLineIndentInches;
      if (lineSpacing != null &&
        (typeof lineSpacing !== "number" || !Number.isFinite(lineSpacing) || lineSpacing < 0.8 || lineSpacing > 3)) {
        throw new InvalidEditorContentError("Paragraph line spacing is invalid.");
      }
      if (firstLineIndentInches != null &&
        (typeof firstLineIndentInches !== "number" || !Number.isFinite(firstLineIndentInches) ||
          firstLineIndentInches < 0 || firstLineIndentInches > 2)) {
        throw new InvalidEditorContentError("First-line indentation is invalid.");
      }
      node.attrs = {
        level,
        ...(textAlign != null && { textAlign }),
        ...(lineSpacing != null && { lineSpacing }),
        ...(firstLineIndentInches != null && { firstLineIndentInches }),
      };
    } else if (value.type === "paragraph") {
      const textAlign = value.attrs.textAlign;
      if (textAlign != null && !["left", "center", "right", "justify"].includes(String(textAlign))) {
        throw new InvalidEditorContentError("Text alignment is invalid.");
      }
      const lineSpacing = value.attrs.lineSpacing;
      const firstLineIndentInches = value.attrs.firstLineIndentInches;
      if (lineSpacing != null &&
        (typeof lineSpacing !== "number" || !Number.isFinite(lineSpacing) || lineSpacing < 0.8 || lineSpacing > 3)) {
        throw new InvalidEditorContentError("Paragraph line spacing is invalid.");
      }
      if (firstLineIndentInches != null &&
        (typeof firstLineIndentInches !== "number" || !Number.isFinite(firstLineIndentInches) ||
          firstLineIndentInches < 0 || firstLineIndentInches > 2)) {
        throw new InvalidEditorContentError("First-line indentation is invalid.");
      }
      if (textAlign != null || lineSpacing != null || firstLineIndentInches != null) {
        node.attrs = {
          ...(textAlign != null && { textAlign }),
          ...(lineSpacing != null && { lineSpacing }),
          ...(firstLineIndentInches != null && { firstLineIndentInches }),
        };
      }
    } else if (value.type === "orderedList") {
      const start = value.attrs.start;
      if (start !== undefined && (!Number.isSafeInteger(start) || (start as number) < 1 || (start as number) > 10_000)) {
        throw new InvalidEditorContentError("Ordered-list start values are invalid.");
      }
      node.attrs = start === undefined ? {} : { start };
    } else if (value.type === "image") {
      const src = value.attrs.src;
      if (typeof src !== "string" || src.length > 2_000 || !/^https:\/\//i.test(src)) {
        throw new InvalidEditorContentError("Images must use a secure HTTPS URL.");
      }
      node.attrs = {
        src,
        ...(typeof value.attrs.alt === "string" && { alt: value.attrs.alt.slice(0, 500) }),
        ...(typeof value.attrs.title === "string" && { title: value.attrs.title.slice(0, 500) }),
        ...(typeof value.attrs.width === "number" && Number.isSafeInteger(value.attrs.width) &&
          value.attrs.width >= 10 && value.attrs.width <= 2_000 && { width: value.attrs.width }),
        ...(typeof value.attrs.height === "number" && Number.isSafeInteger(value.attrs.height) &&
          value.attrs.height >= 10 && value.attrs.height <= 2_000 && { height: value.attrs.height }),
      };
    } else if (value.type === "shape") {
      const shape = value.attrs.shape;
      const pngData = value.attrs.pngData;
      if (
        !["rectangle", "ellipse", "line", "arrow"].includes(String(shape)) ||
        typeof pngData !== "string" ||
        pngData.length > 200_000 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(pngData)
      ) {
        throw new InvalidEditorContentError("The saved shape is invalid.");
      }
      const png = Buffer.from(pngData, "base64");
      const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (
        png.length < 24 ||
        !png.subarray(0, 8).equals(pngSignature) ||
        png.readUInt32BE(16) !== 640 ||
        png.readUInt32BE(20) !== 400
      ) {
        throw new InvalidEditorContentError("The shape image data is invalid.");
      }
      node.attrs = { shape, pngData };
    }
  }

  if (value.marks !== undefined) {
    if (value.type !== "text" || !Array.isArray(value.marks) || value.marks.length > 10) {
      throw new InvalidEditorContentError("Editor marks are invalid.");
    }
    node.marks = value.marks.map((mark) => {
      if (!isRecord(mark) || typeof mark.type !== "string" || !allowedMarkTypes.has(mark.type)) {
        throw new InvalidEditorContentError("The editor document contains an unsupported mark.");
      }
      if (mark.type === "textStyle") {
        const fontFamily = isRecord(mark.attrs) ? mark.attrs.fontFamily : undefined;
        const fontSize = isRecord(mark.attrs) ? mark.attrs.fontSize : undefined;
        if (
          fontFamily != null &&
          (typeof fontFamily !== "string" || fontFamily.length > 80 || !/^[A-Za-z0-9 ,'-]+$/.test(fontFamily))
        ) {
          throw new InvalidEditorContentError("The editor font family is invalid.");
        }
        if (fontSize != null &&
          (typeof fontSize !== "string" || !/^\d{1,2}(?:\.\d{1,2})?pt$/.test(fontSize) ||
            Number.parseFloat(fontSize) < 6 || Number.parseFloat(fontSize) > 36)) {
          throw new InvalidEditorContentError("The editor font size is invalid.");
        }
        return {
          type: "textStyle",
          ...((fontFamily || fontSize) && {
            attrs: {
              ...(typeof fontFamily === "string" && { fontFamily }),
              ...(typeof fontSize === "string" && { fontSize }),
            },
          }),
        };
      }
      if (mark.type !== "link") return { type: mark.type };
      const href = isRecord(mark.attrs) ? mark.attrs.href : undefined;
      if (
        typeof href !== "string" ||
        href.length > 2_000 ||
        !/^(https:\/\/|mailto:|\/)/i.test(href)
      ) {
        throw new InvalidEditorContentError("Links must use HTTPS, mailto, or a same-site path.");
      }
      return { type: "link", attrs: { href } };
    });
  }

  if (value.content !== undefined) {
    if (!Array.isArray(value.content)) {
      throw new InvalidEditorContentError("Editor node content must be an array.");
    }
    node.content = value.content.map((child) => sanitizeEditorNode(child, state, depth + 1));
  }
  if (value.type === "doc" && !Array.isArray(node.content)) {
    throw new InvalidEditorContentError("The editor document must contain a content array.");
  }
  return node;
}

function extractText(node: EditorNode): string {
  if (node.type === "text") {
    let text = node.text || "";
    for (const mark of node.marks || []) {
      if (mark.type === "bold") text = `**${text}**`;
      if (mark.type === "italic") text = `*${text}*`;
      if (mark.type === "code") text = `\`${text}\``;
      if (mark.type === "link" && mark.attrs?.href) text = `[${text}](${mark.attrs.href})`;
    }
    return text;
  }
  if (node.type === "hardBreak" || node.type === "horizontalRule") return "\n";
  if (node.type === "pageBreak") return "\n[PAGE BREAK]\n";
  if (node.type === "image") return `[Image: ${node.attrs?.alt || "inserted image"}]`;
  if (node.type === "shape") return `[Shape: ${node.attrs?.shape || "illustration"}]`;
  const content = node.content || [];
  if (node.type === "heading") {
    const level = typeof node.attrs?.level === "number" ? node.attrs.level : 1;
    return `${"#".repeat(level)} ${content.map(extractText).join("")}`;
  }
  if (node.type === "doc") return content.map(extractText).join("\n\n");
  if (node.type === "bulletList") return content.map((item) => `- ${extractText(item)}`).join("\n");
  if (node.type === "orderedList") {
    const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
    return content.map((item, index) => `${start + index}. ${extractText(item)}`).join("\n");
  }
  if (node.type === "table") {
    return content.map((row, index) => {
      const rowText = extractText(row);
      const separator = index === 0
        ? `\n| ${row.content?.map(() => "---").join(" | ") || ""} |`
        : "";
      return `${rowText}${separator}`;
    }).join("\n");
  }
  if (node.type === "tableRow") return `| ${content.map(extractText).join(" | ")} |`;
  if (node.type === "paragraph" || node.type === "tableCell" || node.type === "tableHeader") {
    return content.map(extractText).join("");
  }
  if (node.type === "listItem" || node.type === "blockquote" || node.type === "codeBlock") {
    return content.map(extractText).join("\n");
  }
  return content.map(extractText).join("");
}

function isValidProjectId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !value.includes("/");
}

function isValidSectionKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(value);
}

async function getOwnedProject(projectId: string, userId: string) {
  const projectRef = getAdminDb().collection("projects").doc(projectId);
  const snapshot = await projectRef.get();
  if (!snapshot.exists) return { response: NextResponse.json({ error: "Project not found." }, { status: 404 }) };
  const project = snapshot.data()!;
  if (project.userId !== userId && project.ownerId !== userId) {
    return { response: NextResponse.json({ error: "You do not have access to this project." }, { status: 403 }) };
  }
  return { projectRef, project };
}

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const url = new URL(req.url);
    const projectId = url.searchParams.get("projectId");
    const sectionKey = url.searchParams.get("sectionKey");
    if (!isValidProjectId(projectId) || !isValidSectionKey(sectionKey)) {
      return NextResponse.json({ error: "A valid project ID and section key are required." }, { status: 400 });
    }

    const ownedProject = await getOwnedProject(projectId, userId);
    if ("response" in ownedProject) return ownedProject.response;
    const sectionSnapshot = await ownedProject.projectRef.collection("sections").doc(sectionKey).get();
    const section = sectionSnapshot.data();
    return NextResponse.json({
      contentJson: section?.contentJson || null,
      version: section?.version || 0,
      documentSettings: normalizeDocumentSettings(ownedProject.project.documentSettings),
    });
  } catch (error) {
    console.error("Section load failed:", error);
    return NextResponse.json({ error: "Unable to load this section." }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const contentLength = Number(req.headers.get("content-length") || 0);
    if (contentLength > 2_000_000) {
      return NextResponse.json({ error: "Editor content must be 2 MB or smaller." }, { status: 413 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "The editor save request must contain valid JSON." }, { status: 400 });
    }
    if (!isRecord(body) || !isValidProjectId(body.projectId) || !isValidSectionKey(body.sectionKey)) {
      return NextResponse.json({ error: "A valid project ID and section key are required." }, { status: 400 });
    }
    const projectId = body.projectId;
    const sectionKey = body.sectionKey;
    const ownedProject = await getOwnedProject(projectId, userId);
    if ("response" in ownedProject) return ownedProject.response;
    const documentSettings = body.documentSettings === undefined
      ? undefined
      : parseDocumentSettings(body.documentSettings);
    if (body.documentSettings !== undefined && !documentSettings) {
      return NextResponse.json({ error: "Document header or footer settings are invalid." }, { status: 400 });
    }

    let contentJson: EditorNode;
    try {
      contentJson = sanitizeEditorNode(body.contentJson, { count: 0 });
    } catch (error) {
      if (error instanceof InvalidEditorContentError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
    if (contentJson.type !== "doc") {
      return NextResponse.json({ error: "The saved editor content must be a document." }, { status: 400 });
    }
    if (Buffer.byteLength(JSON.stringify(contentJson), "utf8") > 900_000) {
      return NextResponse.json({ error: "The editor document must be smaller than 900 KB." }, { status: 413 });
    }

    const contentText = extractText(contentJson).trim();
    const contentHash = createHash("sha256").update(JSON.stringify(contentJson)).digest("hex");
    const sectionRef = ownedProject.projectRef.collection("sections").doc(sectionKey);
    const result = await getAdminDb().runTransaction(async (transaction) => {
      const previousSnapshot = await transaction.get(sectionRef);
      const previous = previousSnapshot.data();
      if (previous?.contentHash === contentHash) {
        if (documentSettings) {
          transaction.update(ownedProject.projectRef, {
            documentSettings,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return { version: Number(previous.version) || 1, changed: false };
      }

      const previousVersion = Number(previous?.version) || 0;
      const version = previousVersion + 1;
      if (previousSnapshot.exists && previous?.contentJson) {
        const historyRef = sectionRef.collection("versions").doc(`v${previousVersion}`);
        transaction.set(historyRef, {
          version: previousVersion,
          contentJson: previous.contentJson,
          contentText: previous.contentText || "",
          savedAt: previous.updatedAt || FieldValue.serverTimestamp(),
        });
      }
      transaction.set(sectionRef, {
        contentJson,
        contentText,
        contentHash,
        version,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: userId,
      });
      transaction.update(ownedProject.projectRef, {
        [`content.${sectionKey}`]: contentText,
        ...(documentSettings && { documentSettings }),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { version, changed: true };
    });
    return NextResponse.json({ success: true, contentText, ...result });
  } catch (error) {
    console.error("Section save failed:", error);
    return NextResponse.json({ error: "Unable to save this section." }, { status: 500 });
  }
}
