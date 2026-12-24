"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Extension, Node, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import Underline from "@tiptap/extension-underline";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import Image from "@tiptap/extension-image";
import FontFamily from "@tiptap/extension-font-family";
import TextStyle from "@tiptap/extension-text-style";
import { auth } from "@/lib/firebase";
import { readApiResponse } from "@/lib/client-api";
import { plainTextToEditorDocument } from "@/lib/editor-content";
import {
  DEFAULT_DOCUMENT_SETTINGS,
  parseDocumentSettings,
  type DocumentSettings,
} from "@/lib/document-settings";
import { getEditorShapeSvg, isEditorShape, type EditorShape } from "@/lib/editor-shapes";

export interface FullDocumentSectionInput {
  key: string;
  label: string;
  text: string;
}

interface FullDocumentEditorProps {
  projectId: string;
  projectTitle: string;
  sections: FullDocumentSectionInput[];
  initialSectionKey?: string;
  onSectionSaved: (sectionKey: string, contentText: string) => void;
  onExport: () => void;
  onClose: () => void;
}

const StyledTextStyle = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fontSize: {
        default: null,
        parseHTML: (element) => element.style.fontSize || null,
        renderHTML: (attributes) =>
          attributes.fontSize ? { style: `font-size: ${attributes.fontSize}` } : {},
      },
    };
  },
});

const ParagraphFormatting = Extension.create({
  name: "paragraphFormatting",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          lineSpacing: {
            default: null,
            parseHTML: (element) => {
              const value = Number.parseFloat(element.style.lineHeight);
              return Number.isFinite(value) ? value : null;
            },
            renderHTML: (attributes) =>
              typeof attributes.lineSpacing === "number"
                ? { style: `line-height: ${attributes.lineSpacing}` }
                : {},
          },
          firstLineIndentInches: {
            default: null,
            parseHTML: (element) => {
              const match = element.style.textIndent.match(/^(\d+(?:\.\d+)?)in$/);
              return match ? Number.parseFloat(match[1]) : null;
            },
            renderHTML: (attributes) =>
              typeof attributes.firstLineIndentInches === "number"
                ? { style: `text-indent: ${attributes.firstLineIndentInches}in` }
                : {},
          },
        },
      },
    ];
  },
});

const PageBreakNode = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: 'div[data-page-break="true"]' }],
  renderHTML: () => ["div", { "data-page-break": "true", class: "editor-page-break" }],
});

function getShapeElement(shape: EditorShape) {
  switch (shape) {
    case "rectangle":
      return [
        "rect",
        { x: "28", y: "28", width: "584", height: "344", rx: "4", fill: "#dbeafe", stroke: "#1f2937", "stroke-width": "8" },
      ] as const;
    case "ellipse":
      return [
        "ellipse",
        { cx: "320", cy: "200", rx: "260", ry: "150", fill: "#dcfce7", stroke: "#1f2937", "stroke-width": "8" },
      ] as const;
    case "line":
      return [
        "line",
        { x1: "40", y1: "200", x2: "600", y2: "200", stroke: "#1f2937", "stroke-width": "10", "stroke-linecap": "round" },
      ] as const;
    case "arrow":
      return [
        "g",
        {},
        ["line", { x1: "40", y1: "200", x2: "560", y2: "200", stroke: "#1f2937", "stroke-width": "10", "stroke-linecap": "round" }],
        ["polygon", { points: "540,130 620,200 540,270", fill: "#1f2937" }],
      ] as const;
  }
}

const ShapeNode = Node.create({
  name: "shape",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      shape: {
        default: "rectangle",
        parseHTML: (element) => element.getAttribute("data-research-shape") || "rectangle",
      },
      pngData: { default: null, parseHTML: () => null },
    };
  },
  parseHTML: () => [{ tag: "div[data-research-shape]" }],
  renderHTML: ({ HTMLAttributes }) => {
    const shape = isEditorShape(HTMLAttributes.shape) ? HTMLAttributes.shape : "rectangle";
    return [
      "div",
      {
        "data-research-shape": shape,
        class: "my-4 flex justify-center border border-dashed border-gray-300 bg-gray-50 p-3",
      },
      [
        "svg",
        {
          viewBox: "0 0 640 400",
          class: "h-auto w-72 max-w-full",
          role: "img",
          "aria-label": `${shape} diagram shape`,
        },
        getShapeElement(shape),
      ],
    ];
  },
});

async function renderShapePng(shape: EditorShape): Promise<string> {
  const image = new window.Image();
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(getEditorShapeSvg(shape))}`;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Unable to prepare this shape for Word export."));
    image.src = svgUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 400;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Unable to prepare this shape for Word export.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

async function attachShapeImages(node: JSONContent): Promise<JSONContent> {
  if (node.type === "shape" && isEditorShape(node.attrs?.shape)) {
    return {
      ...node,
      attrs: {
        ...node.attrs,
        shape: node.attrs.shape,
        pngData: await renderShapePng(node.attrs.shape),
      },
    };
  }
  if (!Array.isArray(node.content)) return node;
  return {
    ...node,
    content: await Promise.all(node.content.map(attachShapeImages)),
  };
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function replaceTextInJson(
  node: JSONContent,
  findQuery: string,
  replaceWith: string,
  matchCase: boolean,
  counter: { count: number }
): JSONContent {
  if (typeof node.text === "string" && findQuery) {
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, matchCase ? "g" : "gi");
    const matches = node.text.match(regex);
    if (matches && matches.length > 0) {
      counter.count += matches.length;
      return { ...node, text: node.text.replace(regex, replaceWith) };
    }
    return node;
  }
  if (!Array.isArray(node.content)) return node;
  return {
    ...node,
    content: node.content.map((child) => replaceTextInJson(child, findQuery, replaceWith, matchCase, counter)),
  };
}

export default function FullDocumentEditor({
  projectId,
  projectTitle,
  sections,
  initialSectionKey,
  onSectionSaved,
  onExport,
  onClose,
}: FullDocumentEditorProps) {
  const [activeKey, setActiveKey] = useState<string>(
    initialSectionKey && sections.some((s) => s.key === initialSectionKey)
      ? initialSectionKey
      : sections[0]?.key ?? ""
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showHeaderFooter, setShowHeaderFooter] = useState(false);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [findNotice, setFindNotice] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(100);
  const [fontFamily, setFontFamily] = useState("");
  const [fontSize, setFontSize] = useState("");
  const [lineSpacing, setLineSpacing] = useState("");
  const [firstLineIndentInches, setFirstLineIndentInches] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [loadingSection, setLoadingSection] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [documentSettings, setDocumentSettings] = useState<DocumentSettings>(DEFAULT_DOCUMENT_SETTINGS);

  const [cachedDocs, setCachedDocs] = useState<Record<string, JSONContent>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Record<string, boolean>>({});
  const [sectionWords, setSectionWords] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const section of sections) {
      initial[section.key] = countWords(section.text);
    }
    return initial;
  });

  const activeKeyRef = useRef(activeKey);
  useEffect(() => {
    activeKeyRef.current = activeKey;
  }, [activeKey]);
  const hydratingRef = useRef(false);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      Underline,
      StyledTextStyle,
      FontFamily,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      ParagraphFormatting,
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      Image.configure({ allowBase64: false }),
      PageBreakNode,
      ShapeNode,
    ],
    content: { type: "doc", content: [{ type: "paragraph" }] },
    editorProps: {
      attributes: {
        class: "min-h-[257mm] w-full focus:outline-none prose max-w-none",
      },
    },
    onUpdate: ({ editor: instance }) => {
      if (hydratingRef.current) return;
      const key = activeKeyRef.current;
      if (!key) return;
      const json = instance.getJSON();
      const words = countWords(instance.getText());
      setCachedDocs((prev) => ({ ...prev, [key]: json }));
      setDirtyKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
      setSectionWords((prev) => (prev[key] === words ? prev : { ...prev, [key]: words }));
      setStatusMessage(null);
    },
  });

  const dirtyCount = useMemo(
    () => Object.values(dirtyKeys).filter(Boolean).length,
    [dirtyKeys]
  );

  const totalWords = useMemo(
    () => sections.reduce((sum, s) => sum + (sectionWords[s.key] ?? 0), 0),
    [sectionWords, sections]
  );
  const totalPages = Math.max(1, Math.ceil(totalWords / 250));
  const activeSection = sections.find((s) => s.key === activeKey);
  const activeWordCount = sectionWords[activeKey] ?? 0;

  useEffect(() => {
    if (!editor || !activeKey) return;
    let cancelled = false;

    const loadSection = async () => {
      if (cachedDocs[activeKey]) {
        hydratingRef.current = true;
        editor.commands.setContent(cachedDocs[activeKey], false);
        hydratingRef.current = false;
        return;
      }

      setLoadingSection(true);
      setError(null);
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) throw new Error("Please sign in again to load this section.");
        const response = await fetch(
          `/api/sections?projectId=${encodeURIComponent(projectId)}&sectionKey=${encodeURIComponent(activeKey)}`,
          { headers: { Authorization: `Bearer ${idToken}` } }
        );
        const data = await readApiResponse<{
          contentJson?: JSONContent | null;
          contentText?: string;
          documentSettings?: unknown;
        }>(response, "Unable to load this section.");
        if (cancelled) return;

        if (data.documentSettings) {
          const parsedSettings = parseDocumentSettings(data.documentSettings);
          if (parsedSettings) setDocumentSettings(parsedSettings);
        }

        const fallbackText =
          typeof data.contentText === "string"
            ? data.contentText
            : sections.find((s) => s.key === activeKey)?.text ?? "";
        const doc =
          data.contentJson && data.contentJson.type === "doc"
            ? data.contentJson
            : plainTextToEditorDocument(fallbackText);

        hydratingRef.current = true;
        editor.commands.setContent(doc, false);
        hydratingRef.current = false;

        setCachedDocs((prev) => ({ ...prev, [activeKey]: doc }));
        setSectionWords((prev) => ({ ...prev, [activeKey]: countWords(editor.getText()) }));
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load this section.");
        }
      } finally {
        if (!cancelled) setLoadingSection(false);
      }
    };

    void loadSection();
    return () => {
      cancelled = true;
    };
    // Intentionally omit cachedDocs so editing the active doc doesn't trigger re-hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, editor, projectId]);

  useEffect(() => {
    if (dirtyCount === 0) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirtyCount]);

  const saveSingleSection = useCallback(
    async (key: string, docJson: JSONContent): Promise<boolean> => {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before saving.");
      const contentJson = await attachShapeImages(docJson);
      const response = await fetch("/api/sections", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          sectionKey: key,
          contentJson,
          documentSettings,
        }),
      });
      const data = await readApiResponse<{ contentText?: string }>(
        response,
        "We couldn't save this section. Please try again."
      );
      if (typeof data.contentText !== "string") {
        throw new Error("The server did not return the saved section text.");
      }
      onSectionSaved(key, data.contentText);
      setDirtyKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return true;
    },
    [documentSettings, onSectionSaved, projectId]
  );

  const handleSaveActive = useCallback(async () => {
    if (!editor || saving || !activeKey) return;
    setSaving(true);
    setError(null);
    try {
      const currentJson = editor.getJSON();
      setCachedDocs((prev) => ({ ...prev, [activeKey]: currentJson }));
      await saveSingleSection(activeKey, currentJson);
      setStatusMessage("Section saved");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this section.");
    } finally {
      setSaving(false);
    }
  }, [activeKey, editor, saveSingleSection, saving]);

  const handleSaveAll = useCallback(async () => {
    if (!editor || saving) return;
    const keysToSave = Array.from(
      new Set(Object.keys(dirtyKeys).filter((key) => dirtyKeys[key]))
    );
    if (keysToSave.length === 0) {
      setStatusMessage("All sections already saved");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const latestActiveJson = editor.getJSON();
      const snapshots: Record<string, JSONContent> = {
        ...cachedDocs,
        ...(activeKey ? { [activeKey]: latestActiveJson } : {}),
      };
      for (const key of keysToSave) {
        const doc = snapshots[key];
        if (!doc) continue;
        await saveSingleSection(key, doc);
      }
      setStatusMessage(`Saved ${keysToSave.length} ${keysToSave.length === 1 ? "section" : "sections"}`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save all sections.");
    } finally {
      setSaving(false);
    }
  }, [activeKey, cachedDocs, dirtyKeys, editor, saveSingleSection, saving]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSaveActive();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setShowFindReplace((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSaveActive]);

  const updateParagraphFormatting = (
    attribute: "lineSpacing" | "firstLineIndentInches",
    value: number
  ) => {
    if (!editor) return;
    editor.chain().focus().updateAttributes("paragraph", { [attribute]: value }).run();
    editor.chain().focus().updateAttributes("heading", { [attribute]: value }).run();
  };

  const addImage = () => {
    if (!editor) return;
    try {
      const url = new URL(imageUrl.trim());
      if (url.protocol !== "https:") {
        setError("Only HTTPS Firebase Storage image URLs can be embedded.");
        return;
      }
      editor.chain().focus().setImage({ src: url.href }).run();
      setImageUrl("");
      setError(null);
    } catch {
      setError("Enter a valid HTTPS image URL.");
    }
  };

  const insertShape = (shape: EditorShape) => {
    editor?.chain().focus().insertContent({ type: "shape", attrs: { shape } }).run();
  };

  const handleReplaceAll = () => {
    if (!editor || !findQuery) return;
    const counter = { count: 0 };
    const updated = replaceTextInJson(editor.getJSON(), findQuery, replaceQuery, matchCase, counter);
    if (counter.count === 0) {
      setFindNotice("No matches found in this section.");
      return;
    }
    editor.commands.setContent(updated, true);
    setFindNotice(`Replaced ${counter.count} ${counter.count === 1 ? "match" : "matches"} in this section.`);
  };

  const handleClose = () => {
    if (saving) return;
    if (dirtyCount > 0) {
      const shouldClose = window.confirm(
        `You have ${dirtyCount} unsaved ${dirtyCount === 1 ? "section" : "sections"}. Close without saving?`
      );
      if (!shouldClose) return;
    }
    onClose();
  };

  const isInTable = Boolean(editor?.isActive("table"));

  return (
    <div className="fixed inset-0 z-[120] flex flex-col bg-gray-100 text-gray-900">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 py-2.5 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => setSidebarOpen((open) => !open)}
            className="rounded border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50"
            aria-label={sidebarOpen ? "Hide document outline" : "Show document outline"}
          >
            {sidebarOpen ? "Hide Outline" : "Outline"}
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-black text-gray-900">
              {projectTitle || "Full Document Studio"}
            </p>
            <p className="truncate text-[11px] text-gray-500">
              {activeSection?.label || "Select a section"} · {totalWords.toLocaleString()} total words · ~{totalPages} pages
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            role="status"
            className={`min-w-[8rem] text-right text-xs font-semibold tabular-nums ${
              error
                ? "text-red-700"
                : dirtyCount > 0
                  ? "text-amber-700"
                  : "text-green-700"
            }`}
          >
            {saving
              ? "Saving..."
              : statusMessage
                ? statusMessage
                : dirtyCount > 0
                  ? `${dirtyCount} unsaved ${dirtyCount === 1 ? "section" : "sections"}`
                  : "All sections saved"}
          </span>

          <button
            type="button"
            onClick={() => void handleSaveActive()}
            disabled={!editor || loadingSection || saving || !dirtyKeys[activeKey]}
            className="rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-bold text-gray-900 hover:bg-gray-50 disabled:opacity-40"
          >
            Save section
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAll()}
            disabled={!editor || loadingSection || saving || dirtyCount === 0}
            className="rounded-lg bg-black px-3.5 py-2 text-xs font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
          >
            {saving ? "Saving..." : `Save all${dirtyCount > 0 ? ` (${dirtyCount})` : ""}`}
          </button>
          <button
            type="button"
            onClick={onExport}
            className="rounded-lg bg-[#d97706] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#b45309]"
          >
            Export
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-gray-200 px-3 py-2 text-xs font-bold text-gray-600 hover:border-red-300 hover:text-red-700"
          >
            Close ✕
          </button>
        </div>
      </header>

      {editor && (
        <div className="shrink-0 border-b border-gray-200 bg-white px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" disabled={loadingSection || saving || !editor.can().undo()} onClick={() => editor.chain().focus().undo().run()} className="editor-tool" title="Undo (Ctrl+Z)">Undo</button>
            <button type="button" disabled={loadingSection || saving || !editor.can().redo()} onClick={() => editor.chain().focus().redo().run()} className="editor-tool" title="Redo (Ctrl+Y)">Redo</button>
            <span className="mx-1 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => editor.chain().focus().toggleBold().run()} className={`editor-tool font-bold ${editor.isActive("bold") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}>B</button>
            <button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} className={`editor-tool italic ${editor.isActive("italic") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}>I</button>
            <button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} className={`editor-tool underline ${editor.isActive("underline") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}>U</button>
            <button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} className={`editor-tool line-through ${editor.isActive("strike") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}>S</button>
            <button type="button" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()} className="editor-tool" title="Clear formatting">Clear</button>
            <span className="mx-1 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => editor.chain().focus().setParagraph().run()} className={`editor-tool ${editor.isActive("paragraph") ? "border-black bg-gray-100 font-bold" : ""}`}>P</button>
            <button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={`editor-tool ${editor.isActive("heading", { level: 1 }) ? "border-black bg-gray-100 font-bold" : ""}`}>H1</button>
            <button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={`editor-tool ${editor.isActive("heading", { level: 2 }) ? "border-black bg-gray-100 font-bold" : ""}`}>H2</button>
            <button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={`editor-tool ${editor.isActive("heading", { level: 3 }) ? "border-black bg-gray-100 font-bold" : ""}`}>H3</button>
            <span className="mx-1 h-4 w-px bg-gray-200" aria-hidden="true" />

            <select
              value={fontFamily}
              onChange={(event) => {
                setFontFamily(event.target.value);
                if (event.target.value) editor.chain().focus().setFontFamily(event.target.value).run();
              }}
              aria-label="Font family"
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Font</option>
              <option value="Times New Roman">Times New Roman</option>
              <option value="Georgia">Georgia</option>
              <option value="Garamond">Garamond</option>
              <option value="Arial">Arial</option>
              <option value="Calibri">Calibri</option>
            </select>
            <select
              value={fontSize}
              onChange={(event) => {
                setFontSize(event.target.value);
                editor.chain().focus().setMark("textStyle", { fontSize: event.target.value || null }).run();
              }}
              aria-label="Font size"
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Size</option>
              {[10, 11, 12, 14, 16, 18, 24, 36].map((size) => (
                <option key={size} value={`${size}pt`}>{size} pt</option>
              ))}
            </select>
            <span className="mx-1 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} className={`editor-tool ${editor.isActive("bulletList") ? "border-black bg-gray-100 font-bold" : ""}`}>Bullets</button>
            <button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={`editor-tool ${editor.isActive("orderedList") ? "border-black bg-gray-100 font-bold" : ""}`}>Numbered</button>
            <button type="button" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={`editor-tool ${editor.isActive("blockquote") ? "border-black bg-gray-100 font-bold" : ""}`}>Quote</button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign("left").run()} className="editor-tool">Left</button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign("center").run()} className="editor-tool">Center</button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign("right").run()} className="editor-tool">Right</button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign("justify").run()} className="editor-tool">Justify</button>

            <select
              value={lineSpacing}
              onChange={(event) => {
                setLineSpacing(event.target.value);
                if (event.target.value) updateParagraphFormatting("lineSpacing", Number(event.target.value));
              }}
              aria-label="Line spacing"
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Spacing</option>
              <option value="1">1.0</option>
              <option value="1.15">1.15</option>
              <option value="1.5">1.5</option>
              <option value="2">2.0</option>
            </select>
            <select
              value={firstLineIndentInches}
              onChange={(event) => {
                setFirstLineIndentInches(event.target.value);
                if (event.target.value) updateParagraphFormatting("firstLineIndentInches", Number(event.target.value));
              }}
              aria-label="First-line indent"
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Indent</option>
              <option value="0">0 in</option>
              <option value="0.5">0.5 in</option>
              <option value="1">1 in</option>
              <option value="1.5">1.5 in</option>
              <option value="2">2 in</option>
            </select>
            <span className="mx-1 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} className="editor-tool">+ Table</button>
            {isInTable && (
              <>
                <button type="button" onClick={() => editor.chain().focus().addRowAfter().run()} className="editor-tool">+ Row</button>
                <button type="button" onClick={() => editor.chain().focus().deleteRow().run()} className="editor-tool">− Row</button>
                <button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()} className="editor-tool">+ Col</button>
                <button type="button" onClick={() => editor.chain().focus().deleteColumn().run()} className="editor-tool">− Col</button>
                <button type="button" onClick={() => editor.chain().focus().deleteTable().run()} className="editor-tool text-red-700">Del Table</button>
              </>
            )}
            <select
              defaultValue=""
              onChange={(event) => {
                if (isEditorShape(event.target.value)) insertShape(event.target.value);
                event.target.value = "";
              }}
              aria-label="Insert shape"
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Shape</option>
              <option value="rectangle">Rectangle</option>
              <option value="ellipse">Oval</option>
              <option value="line">Line</option>
              <option value="arrow">Arrow</option>
            </select>
            <button type="button" onClick={() => editor.chain().focus().setHorizontalRule().run()} className="editor-tool">Divider</button>
            <button type="button" onClick={() => editor.chain().focus().insertContent({ type: "pageBreak" }).run()} className="editor-tool">Page break</button>
            <button type="button" onClick={() => setShowFindReplace((open) => !open)} className={`editor-tool ${showFindReplace ? "border-black bg-gray-100 font-bold" : ""}`}>Find</button>
            <button type="button" onClick={() => setShowHeaderFooter((open) => !open)} className={`editor-tool ${showHeaderFooter ? "border-black bg-gray-100 font-bold" : ""}`}>Header/Footer</button>

            <div className="ml-auto flex items-center gap-1.5">
              <input
                type="url"
                value={imageUrl}
                onChange={(event) => setImageUrl(event.target.value)}
                placeholder="Firebase image URL"
                aria-label="Firebase image URL"
                className="w-36 rounded border border-gray-300 px-2 py-1 text-xs"
              />
              <button type="button" disabled={!imageUrl.trim()} onClick={addImage} className="editor-tool">Add image</button>
              <select
                value={String(zoom)}
                onChange={(event) => setZoom(Number(event.target.value))}
                aria-label="Zoom level"
                className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
              >
                <option value="85">85%</option>
                <option value="100">100%</option>
                <option value="115">115%</option>
                <option value="125">125%</option>
              </select>
            </div>
          </div>

          {showFindReplace && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-2">
              <input
                type="text"
                value={findQuery}
                onChange={(event) => {
                  setFindQuery(event.target.value);
                  setFindNotice(null);
                }}
                placeholder="Find in section..."
                className="w-44 rounded border border-gray-300 px-2.5 py-1 text-xs"
              />
              <input
                type="text"
                value={replaceQuery}
                onChange={(event) => setReplaceQuery(event.target.value)}
                placeholder="Replace with..."
                className="w-44 rounded border border-gray-300 px-2.5 py-1 text-xs"
              />
              <label className="flex items-center gap-1 text-xs text-gray-600">
                <input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} />
                Match case
              </label>
              <button type="button" disabled={!findQuery} onClick={handleReplaceAll} className="editor-tool font-bold">
                Replace all
              </button>
              {findNotice && <span className="text-xs text-gray-600">{findNotice}</span>}
            </div>
          )}

          {showHeaderFooter && (
            <div className="mt-2 grid gap-3 border-t border-gray-100 pt-2 sm:grid-cols-2">
              <label className="text-xs font-semibold text-gray-700">
                Running header
                <input
                  type="text"
                  maxLength={160}
                  value={documentSettings.headerText}
                  onChange={(event) => {
                    setDocumentSettings((current) => ({ ...current, headerText: event.target.value }));
                    if (activeKey) setDirtyKeys((prev) => ({ ...prev, [activeKey]: true }));
                  }}
                  className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs font-normal"
                />
              </label>
              <label className="text-xs font-semibold text-gray-700">
                Running footer
                <input
                  type="text"
                  maxLength={160}
                  value={documentSettings.footerText}
                  onChange={(event) => {
                    setDocumentSettings((current) => ({ ...current, footerText: event.target.value }));
                    if (activeKey) setDirtyKeys((prev) => ({ ...prev, [activeKey]: true }));
                  }}
                  className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs font-normal"
                />
              </label>
            </div>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="shrink-0 border-b border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-800">
          {error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-gray-200 bg-white">
            <div className="border-b border-gray-100 px-4 py-3">
              <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500">Document Outline</p>
              <p className="mt-0.5 text-xs text-gray-600">
                {sections.length} {sections.length === 1 ? "section" : "sections"} · manual save only
              </p>
            </div>
            <nav className="flex-1 overflow-y-auto p-2">
              {sections.map((section, index) => {
                const isActive = section.key === activeKey;
                const isDirty = Boolean(dirtyKeys[section.key]);
                return (
                  <button
                    key={section.key}
                    type="button"
                    onClick={() => setActiveKey(section.key)}
                    className={`mb-1 flex w-full items-start justify-between gap-2 rounded-lg px-3 py-2.5 text-left transition-colors ${
                      isActive
                        ? "bg-amber-50 text-amber-950 ring-1 ring-amber-400"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="block truncate text-xs font-bold">
                        {index + 1}. {section.label}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-gray-500 tabular-nums">
                        {(sectionWords[section.key] ?? 0).toLocaleString()} words
                      </span>
                    </div>
                    {isDirty && (
                      <span
                        title="Unsaved changes"
                        className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500"
                      />
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-gray-100 bg-gray-50 px-4 py-3 text-[11px] text-gray-600">
              <p className="font-bold text-gray-800">Shortcuts</p>
              <p className="mt-0.5">Ctrl+S: Save section · Ctrl+F: Find</p>
            </div>
          </aside>
        )}

        <main className="flex-1 overflow-y-auto bg-gray-200 p-4 sm:p-8">
          <div
            className="mx-auto bg-white shadow-lg ring-1 ring-gray-300"
            style={{
              width: "210mm",
              maxWidth: "100%",
              minHeight: "297mm",
              padding: "20mm",
              transform: zoom !== 100 ? `scale(${zoom / 100})` : undefined,
              transformOrigin: "top center",
              marginBottom: zoom > 100 ? `${(zoom - 100) * 1.6}px` : undefined,
            }}
          >
            {documentSettings.headerText && (
              <div className="mb-4 border-b border-gray-200 pb-2 text-center text-xs text-gray-500">
                {documentSettings.headerText}
              </div>
            )}

            {loadingSection ? (
              <div className="flex h-64 items-center justify-center text-sm text-gray-500">
                Loading section content...
              </div>
            ) : (
              <EditorContent editor={editor} />
            )}

            {documentSettings.footerText && (
              <div className="mt-6 border-t border-gray-200 pt-2 text-center text-xs text-gray-500">
                {documentSettings.footerText}
              </div>
            )}
          </div>
        </main>
      </div>

      <footer className="flex shrink-0 items-center justify-between border-t border-gray-200 bg-white px-4 py-1.5 text-[11px] text-gray-600">
        <span className="tabular-nums">
          Section: {activeWordCount.toLocaleString()} words · Document: {totalWords.toLocaleString()} words (~{totalPages} pages)
        </span>
        <span>Manual save mode · zero autosave layout shifts</span>
      </footer>
    </div>
  );
}
