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
import { readApiBody, readApiResponse } from "@/lib/client-api";
import { plainTextToEditorDocument } from "@/lib/editor-content";
import OperationConfirmModal, { OperationQuote } from "@/components/OperationConfirmModal";
import {
  DEFAULT_DOCUMENT_SETTINGS,
  parseDocumentSettings,
} from "@/lib/document-settings";
import type { DocumentSettings } from "@/lib/document-settings";
import { getEditorShapeSvg, isEditorShape, type EditorShape } from "@/lib/editor-shapes";
import SupervisorCollectionsPanel from "@/components/SupervisorCollectionsPanel";

interface ResearchEditorProps {
  projectId: string;
  sectionKey: string;
  initialText: string;
  onSaved: (contentText: string) => void;
  onCancel: () => void;
  onTermsRequired: () => void;
  appendTextOnLoad?: string;
  reviewSections: Array<{ key: string; label: string }>;
  creditBalance: number | null;
  acceptedTerms: boolean | null;
  onBalanceChanged: (balance: number) => void;
}

type HighlightAction = "quick-edit" | "similarity-polish" | "custom-prompt";

const StyledTextStyle = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fontSize: {
        default: null,
        parseHTML: (element) => element.style.fontSize || null,
        renderHTML: (attributes) => attributes.fontSize
          ? { style: `font-size: ${attributes.fontSize}` }
          : {},
      },
    };
  },
});

const ParagraphFormatting = Extension.create({
  name: "paragraphFormatting",
  addGlobalAttributes() {
    return [{
      types: ["paragraph", "heading"],
      attributes: {
        lineSpacing: {
          default: null,
          parseHTML: (element) => {
            const value = Number.parseFloat(element.style.lineHeight);
            return Number.isFinite(value) ? value : null;
          },
          renderHTML: (attributes) => typeof attributes.lineSpacing === "number"
            ? { style: `line-height: ${attributes.lineSpacing}` }
            : {},
        },
        firstLineIndentInches: {
          default: null,
          parseHTML: (element) => {
            const match = element.style.textIndent.match(/^(\d+(?:\.\d+)?)in$/);
            return match ? Number.parseFloat(match[1]) : null;
          },
          renderHTML: (attributes) => typeof attributes.firstLineIndentInches === "number"
            ? { style: `text-indent: ${attributes.firstLineIndentInches}in` }
            : {},
        },
      },
    }];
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
      return ["rect", { x: "28", y: "28", width: "584", height: "344", rx: "4", fill: "#dbeafe", stroke: "#1f2937", "stroke-width": "8" }] as const;
    case "ellipse":
      return ["ellipse", { cx: "320", cy: "200", rx: "260", ry: "150", fill: "#dcfce7", stroke: "#1f2937", "stroke-width": "8" }] as const;
    case "line":
      return ["line", { x1: "40", y1: "200", x2: "600", y2: "200", stroke: "#1f2937", "stroke-width": "10", "stroke-linecap": "round" }] as const;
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
  renderHTML({ node }) {
    const shape = isEditorShape(node.attrs.shape) ? node.attrs.shape : "rectangle";
    return [
      "div",
      {
        "data-research-shape": shape,
        contenteditable: "false",
        class: "my-4 inline-block max-w-full rounded border border-dashed border-gray-400 p-1",
      },
      ["svg", {
        xmlns: "http://www.w3.org/2000/svg",
        width: "320",
        height: "200",
        viewBox: "0 0 640 400",
        role: "img",
        "aria-label": `${shape} shape`,
        class: "max-w-full",
      }, getShapeElement(shape)],
    ];
  },
});

async function rasterizeShape(shape: EditorShape): Promise<string> {
  const image = new window.Image();
  const objectUrl = URL.createObjectURL(new Blob([getEditorShapeSvg(shape)], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Unable to prepare a shape for saving."));
      image.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser cannot prepare shapes for saving.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function attachShapeImages(content: JSONContent): Promise<JSONContent> {
  const copy = JSON.parse(JSON.stringify(content)) as JSONContent;
  const visit = async (node: JSONContent): Promise<void> => {
    if (node.type === "shape") {
      const shape = node.attrs?.shape;
      if (!isEditorShape(shape)) throw new Error("The document contains an unsupported shape.");
      node.attrs = { ...node.attrs, pngData: await rasterizeShape(shape) };
    }
    if (node.content) await Promise.all(node.content.map(visit));
  };
  await visit(copy);
  return copy;
}

export default function ResearchEditor({
  projectId,
  sectionKey,
  initialText,
  onSaved,
  onCancel,
  onTermsRequired,
  appendTextOnLoad,
  reviewSections,
  creditBalance,
  acceptedTerms,
  onBalanceChanged,
}: ResearchEditorProps) {
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "unsaved" | "saving" | "error">("saved");
  const [showToolbar, setShowToolbar] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState("");
  const [fontFamily, setFontFamily] = useState("");
  const [fontSize, setFontSize] = useState("");
  const [lineSpacing, setLineSpacing] = useState("");
  const [firstLineIndentInches, setFirstLineIndentInches] = useState("");
  const [documentSettings, setDocumentSettings] = useState<DocumentSettings>({ ...DEFAULT_DOCUMENT_SETTINGS });
  const [wordCount, setWordCount] = useState(0);
  const [selection, setSelection] = useState<{ from: number; to: number; text: string } | null>(null);
  const selectionRef = useRef<{ from: number; to: number; text: string } | null>(null);
  const [customPrompt, setCustomPrompt] = useState("");
  const [operationQuote, setOperationQuote] = useState<OperationQuote | null>(null);
  const [pendingAction, setPendingAction] = useState<HighlightAction | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<{ from: number; to: number; text: string } | null>(null);
  const [proposal, setProposal] = useState<{ from: number; to: number; original: string; replacement: string } | null>(null);
  const [requestingAi, setRequestingAi] = useState(false);
  const [rememberQuickEdit, setRememberQuickEdit] = useState(false);
  const [quickEditPreferenceLoaded, setQuickEditPreferenceLoaded] = useState(false);
  const [showSupervisorCollections, setShowSupervisorCollections] = useState(false);
  const loadedRef = useRef(false);
  const quickEditPreferenceKey = `etomu:quick-edit-confirmation:v1:${projectId}`;

  const extensions = useMemo(() => [
    StarterKit,
    StyledTextStyle,
    FontFamily.configure({ types: ["textStyle"] }),
    ParagraphFormatting,
    Underline,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    Image.configure({ allowBase64: false }),
    PageBreakNode,
    ShapeNode,
  ], []);

  const editor = useEditor({
    extensions,
    content: plainTextToEditorDocument(initialText),
    editable: false,
    onUpdate: ({ editor: currentEditor }) => {
      const text = currentEditor.getText().trim();
      setWordCount(text ? text.split(/\s+/).length : 0);
      if (loadedRef.current) {
        setHasUnsavedChanges(true);
        setSaveStatus("unsaved");
      }
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      const { from, to } = currentEditor.state.selection;
      const text = from < to ? currentEditor.state.doc.textBetween(from, to, "\n") : "";
      if (text.trim()) {
        const selected = { from, to, text: text.trim() };
        selectionRef.current = selected;
        setSelection(selected);
      } else if (currentEditor.isFocused) {
        selectionRef.current = null;
        setSelection(null);
      }
    },
    editorProps: {
      attributes: {
        class: "min-h-[255mm] outline-none text-[12pt] leading-8 text-gray-900",
      },
    },
  });

  useEffect(() => {
    try {
      setRememberQuickEdit(localStorage.getItem(quickEditPreferenceKey) === "remembered");
    } catch {
      setError("Browser storage is unavailable; quick-edit confirmation will remain enabled.");
    } finally {
      setQuickEditPreferenceLoaded(true);
    }
  }, [quickEditPreferenceKey]);

  useEffect(() => {
    let active = true;
    const loadSection = async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) throw new Error("Please sign in again to edit this section.");
        const params = new URLSearchParams({ projectId, sectionKey });
        const response = await fetch(`/api/sections?${params.toString()}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await readApiResponse<{
          documentSettings: unknown;
          contentJson?: JSONContent | null;
        }>(response, "We couldn't load this chapter. Please try again.");
        const savedSettings = parseDocumentSettings(data.documentSettings);
        if (!savedSettings) throw new Error("The saved document settings are invalid.");
        if (active) setDocumentSettings(savedSettings);
        if (active && editor && data.contentJson) {
          editor.commands.setContent(data.contentJson);
        }
        if (active && editor && appendTextOnLoad?.trim()) {
          const appendedDocument = plainTextToEditorDocument(appendTextOnLoad);
          editor.commands.insertContentAt(editor.state.doc.content.size, [
            { type: "paragraph" },
            ...appendedDocument.content,
          ]);
        }
        if (active) {
          loadedRef.current = true;
          setLoaded(true);
          if (appendTextOnLoad?.trim()) {
            setHasUnsavedChanges(true);
            setSaveStatus("unsaved");
          }
        }
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load saved editor content.");
      } finally {
        if (active) setLoading(false);
      }
    };
    if (editor) void loadSection();
    return () => {
      active = false;
    };
  }, [appendTextOnLoad, editor, projectId, sectionKey]);

  useEffect(() => {
    editor?.setEditable(loaded && !saving && !proposal && !requestingAi);
  }, [editor, loaded, proposal, requestingAi, saving]);

  useEffect(() => {
    if (!editor) return;
    const text = editor.getText().trim();
    setWordCount(text ? text.split(/\s+/).length : 0);
  }, [editor]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!editor || saving) return false;
    setSaving(true);
    setSaveStatus("saving");
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before saving.");
      const contentJson = await attachShapeImages(editor.getJSON());
      const response = await fetch("/api/sections", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          sectionKey,
          contentJson,
          documentSettings,
        }),
      });
      const data = await readApiResponse<{ contentText?: string }>(
        response,
        "We couldn't save this chapter. Please try again."
      );
      if (typeof data.contentText !== "string") {
        throw new Error("The server did not return the saved section text.");
      }
      onSaved(data.contentText);
      setHasUnsavedChanges(false);
      setSaveStatus("saved");
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this section.");
      setSaveStatus("error");
      return false;
    } finally {
      setSaving(false);
    }
  }, [documentSettings, editor, onSaved, projectId, saving, sectionKey]);

  useEffect(() => {
    if (!loaded || !hasUnsavedChanges || saving || saveStatus !== "unsaved") return;
    const timeout = window.setTimeout(() => void save(), 1_000);
    return () => window.clearTimeout(timeout);
  }, [hasUnsavedChanges, loaded, save, saveStatus, saving]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [hasUnsavedChanges]);

  const requestHighlightQuote = async (action: HighlightAction) => {
    const activeSelection = selectionRef.current || selection;
    if (!activeSelection || activeSelection.text.split(/\s+/).length > 500) return;
    if (action === "custom-prompt" && !customPrompt.trim()) {
      setError("Enter an instruction for the custom edit.");
      return;
    }
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before requesting an AI edit.");
      const response = await fetch("/api/credits/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          operation: "highlight-edit",
          projectId,
          chapterKey: sectionKey,
          highlightAction: action,
          wordCount: activeSelection.text.split(/\s+/).length,
          ...(action === "custom-prompt" && { prompt: customPrompt.trim() }),
        }),
      });
      const quote = await readApiResponse<OperationQuote>(
        response,
        "We couldn't calculate the edit cost. Please try again."
      );
      const autoApprove = action === "quick-edit" &&
        quickEditPreferenceLoaded &&
        rememberQuickEdit &&
        quote.requiredCredits <= 2 &&
        quote.currentBalance >= quote.requiredCredits;
      setPendingAction(action);
      setPendingPrompt(action === "custom-prompt" ? customPrompt.trim() : null);
      setPendingSelection(activeSelection);
      setOperationQuote(autoApprove ? null : quote);
      if (autoApprove) {
        void requestHighlight({
          quote,
          action,
          selection: activeSelection,
          prompt: null,
        });
      }
    } catch (quoteError) {
      setError(quoteError instanceof Error ? quoteError.message : "Unable to calculate the highlight-edit cost.");
    }
  };

  const requestHighlight = async (approvedRequest?: {
    quote: OperationQuote;
    action: HighlightAction;
    selection: { from: number; to: number; text: string };
    prompt: string | null;
  }) => {
    const quote = approvedRequest?.quote || operationQuote;
    const action = approvedRequest?.action || pendingAction;
    const selected = approvedRequest?.selection || pendingSelection;
    const prompt = approvedRequest ? approvedRequest.prompt : pendingPrompt;
    if (!quote || !action || !selected || requestingAi) return;
    setRequestingAi(true);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before requesting an AI edit.");
      const response = await fetch("/api/ai/highlight", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          projectId,
          sectionKey,
          selectedText: selected.text,
          action,
          expectedCredits: quote.requiredCredits,
          ...(action === "custom-prompt" && { prompt }),
        }),
      });
      const data = await readApiBody(response) || {};
      if (data.code === "TERMS_REQUIRED") {
        setOperationQuote(null);
        setPendingAction(null);
        setPendingPrompt(null);
        setPendingSelection(null);
        onTermsRequired();
        return;
      }
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `We couldn't prepare this edit. Please try again (HTTP ${response.status}).`
        );
      }
      if (typeof data.replacement !== "string" || !data.replacement.trim()) {
        throw new Error("The AI did not return a replacement.");
      }
      setProposal({
        ...selected,
        original: selected.text,
        replacement: data.replacement,
      });
      setOperationQuote(null);
      setPendingAction(null);
      setPendingPrompt(null);
      setPendingSelection(null);
    } catch (aiError) {
      setOperationQuote(null);
      setPendingAction(null);
      setPendingPrompt(null);
      setPendingSelection(null);
      setError(aiError instanceof Error ? aiError.message : "Unable to generate an AI edit.");
    } finally {
      setRequestingAi(false);
    }
  };

  const acceptProposal = () => {
    if (!editor || !proposal) return;
    const currentText = editor.state.doc.textBetween(proposal.from, proposal.to, "\n").trim();
    if (currentText !== proposal.original.trim()) {
      setError("The selected text changed while the suggestion was being prepared. Reject it and request a new suggestion.");
      setProposal(null);
      return;
    }
    editor.setEditable(true);
    editor.chain().focus().insertContentAt({ from: proposal.from, to: proposal.to }, proposal.replacement).run();
    setProposal(null);
    setError(null);
  };

  if (!editor) {
    return <div className="p-8 text-center text-sm text-gray-500">Preparing editor...</div>;
  }

  const pageEstimate = Math.max(1, Math.ceil(wordCount / 250));
  const addImage = () => {
    let imageHost = "";
    try {
      imageHost = new URL(imageUrl.trim()).hostname.toLowerCase();
    } catch {
      setError("Enter a valid Firebase Storage image URL.");
      return;
    }
    if (
      !/^https:\/\//i.test(imageUrl.trim()) ||
      !["firebasestorage.googleapis.com", "storage.googleapis.com"].includes(imageHost)
    ) {
      setError("DOCX exports support images hosted by Firebase Storage.");
      return;
    }
    editor.chain().focus().setImage({ src: imageUrl.trim() }).run();
    setImageUrl("");
  };
  const updateParagraphFormatting = (attribute: "lineSpacing" | "firstLineIndentInches", value: number) => {
    const nodeType = editor.isActive("heading") ? "heading" : "paragraph";
    editor.chain().focus().updateAttributes(nodeType, { [attribute]: value }).run();
  };
  const changeQuickEditPreference = (enabled: boolean) => {
    try {
      if (enabled) {
        localStorage.setItem(quickEditPreferenceKey, "remembered");
      } else {
        localStorage.removeItem(quickEditPreferenceKey);
      }
      setRememberQuickEdit(enabled);
      setError(null);
    } catch {
      setError("Browser storage is unavailable; the confirmation preference was not changed.");
    }
  };
  const updateDocumentSettings = (update: (current: DocumentSettings) => DocumentSettings) => {
    setDocumentSettings(update);
    if (loadedRef.current) {
      setHasUnsavedChanges(true);
      setSaveStatus("unsaved");
    }
  };
  const insertShape = (shape: EditorShape) => {
    editor.chain().focus().insertContent({ type: "shape", attrs: { shape } }).run();
  };
  const cancelEditing = async () => {
    if (saving) return;
    if (hasUnsavedChanges && !(await save())) return;
    onCancel();
  };

  return (
    <div className="flex h-full flex-col bg-gray-100">
      <div className="sticky top-0 z-30 border-b border-gray-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 p-3">
        <button
          type="button"
          onClick={() => setShowSupervisorCollections((open) => !open)}
          aria-expanded={showSupervisorCollections}
          className="rounded border border-gray-300 px-3 py-1 text-xs font-bold hover:bg-gray-50"
        >
          {showSupervisorCollections ? "Close sharing panel" : "Share with supervisor"}
        </button>
        <span role="status" className={`ml-auto text-xs font-semibold ${
          saveStatus === "error" ? "text-red-700" : saveStatus === "unsaved" ? "text-amber-700" : "text-green-700"
        }`}>
          {saveStatus === "saving" ? "Saving changes..." : saveStatus === "error" ? "Save failed" : saveStatus === "unsaved" ? "Unsaved changes" : "All changes saved"}
        </span>
        <button
          type="button"
          disabled={!loaded || loading || saving}
          onClick={() => void save()}
          className="rounded-lg bg-black px-4 py-2 text-xs font-bold text-white hover:bg-gray-800 disabled:bg-gray-400"
        >
          {saving ? "Saving..." : "Save changes"}
        </button>
        <button
          type="button"
          onClick={() => setShowToolbar((visible) => !visible)}
          aria-label={showToolbar ? "Hide formatting toolbar" : "Show formatting toolbar"}
          title={showToolbar ? "Hide formatting toolbar" : "Show formatting toolbar"}
          className="rounded-lg border border-gray-300 p-2 text-gray-700 hover:bg-gray-100"
        >
          <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            {showToolbar
              ? <path fillRule="evenodd" d="M5.22 12.78a.75.75 0 0 0 1.06 0L10 9.06l3.72 3.72a.75.75 0 1 0 1.06-1.06l-4.25-4.25a.75.75 0 0 0-1.06 0l-4.25 4.25a.75.75 0 0 0 0 1.06Z" clipRule="evenodd" />
              : <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />}
          </svg>
        </button>
        </div>
        {showToolbar ? (
        <div className="border-t border-gray-100 p-3">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div role="group" aria-label="Undo and redo" className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">History</span>
          <div className="flex gap-1">
            <button type="button" disabled={!loaded || saving || !editor.can().undo()} onClick={() => editor.chain().focus().undo().run()} className="editor-tool" title="Undo">Undo</button>
            <button type="button" disabled={!loaded || saving || !editor.can().redo()} onClick={() => editor.chain().focus().redo().run()} className="editor-tool" title="Redo">Redo</button>
          </div>
        </div>
        <div role="group" aria-label="Text formatting" className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Text</span>
          <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleBold().run()} className="editor-tool font-bold">B</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleItalic().run()} className="editor-tool italic">I</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleUnderline().run()} className="editor-tool underline">U</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className="editor-tool">H1</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className="editor-tool">H2</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className="editor-tool">H3</button>
        <select
          value={fontFamily}
          disabled={!loaded || saving}
          onChange={(event) => {
            setFontFamily(event.target.value);
            if (event.target.value) editor.chain().focus().setFontFamily(event.target.value).run();
          }}
          aria-label="Font family"
          className="rounded border border-gray-300 px-2 py-1 text-xs"
        >
          <option value="">Font</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Arial">Arial</option>
          <option value="Calibri">Calibri</option>
          <option value="Georgia">Georgia</option>
        </select>
        <select
          value={fontSize}
          disabled={!loaded || saving}
          onChange={(event) => {
            setFontSize(event.target.value);
            editor.chain().focus().setMark("textStyle", { fontSize: event.target.value || null }).run();
          }}
          aria-label="Font size"
          className="rounded border border-gray-300 px-2 py-1 text-xs"
        >
          <option value="">Size</option>
          {[10, 11, 12, 14, 16, 18, 24, 36].map((size) => (
            <option key={size} value={`${size}pt`}>{size} pt</option>
          ))}
        </select>
          </div>
        </div>
        <div role="group" aria-label="Paragraph formatting" className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Paragraph</span>
          <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleBulletList().run()} className="editor-tool">Bullets</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().toggleOrderedList().run()} className="editor-tool">Numbered</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().setTextAlign("left").run()} className="editor-tool">Left</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().setTextAlign("center").run()} className="editor-tool">Center</button>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().setTextAlign("justify").run()} className="editor-tool">Justify</button>
        <select
          value={lineSpacing}
          disabled={!loaded || saving}
          onChange={(event) => {
            setLineSpacing(event.target.value);
            if (event.target.value) updateParagraphFormatting("lineSpacing", Number(event.target.value));
          }}
          aria-label="Line spacing"
          className="rounded border border-gray-300 px-2 py-1 text-xs"
        >
          <option value="">Line spacing</option>
          <option value="1">Single</option>
          <option value="1.15">1.15</option>
          <option value="1.5">1.5</option>
          <option value="2">Double</option>
        </select>
        <select
          value={firstLineIndentInches}
          disabled={!loaded || saving}
          onChange={(event) => {
            setFirstLineIndentInches(event.target.value);
            if (event.target.value) updateParagraphFormatting("firstLineIndentInches", Number(event.target.value));
          }}
          aria-label="First-line indentation"
          className="rounded border border-gray-300 px-2 py-1 text-xs"
        >
          <option value="">First-line indent</option>
          <option value="0">No indent</option>
          <option value="0.5">0.5 in</option>
          <option value="1">1 in</option>
          <option value="1.5">1.5 in</option>
          <option value="2">2 in</option>
        </select>
          </div>
        </div>
        <div role="group" aria-label="Insert objects" className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Insert</span>
          <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!loaded || saving}
          onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          className="editor-tool"
        >
          Insert table
        </button>
        <select
          defaultValue=""
          disabled={!loaded || saving}
          onChange={(event) => {
            if (isEditorShape(event.target.value)) insertShape(event.target.value);
            event.target.value = "";
          }}
          aria-label="Insert shape"
          className="rounded border border-gray-300 px-2 py-1 text-xs"
        >
          <option value="">Insert shape</option>
          <option value="rectangle">Rectangle</option>
          <option value="ellipse">Circle / oval</option>
          <option value="line">Line</option>
          <option value="arrow">Arrow</option>
        </select>
        <button type="button" disabled={!loaded || saving} onClick={() => editor.chain().focus().setHorizontalRule().run()} className="editor-tool">
          Page divider
        </button>
        <button
          type="button"
          disabled={!loaded || saving}
          onClick={() => editor.chain().focus().insertContent({ type: "pageBreak" }).run()}
          className="editor-tool"
        >
          Page break
        </button>
        <div className="flex items-center gap-1">
          <input
            type="url"
            value={imageUrl}
            onChange={(event) => setImageUrl(event.target.value)}
            disabled={!loaded || saving}
            placeholder="Firebase Storage image URL"
            className="w-40 rounded border border-gray-300 px-2 py-1 text-xs"
            aria-label="Image URL"
          />
          <button type="button" disabled={!loaded || saving || !imageUrl} onClick={addImage} className="editor-tool">Add image</button>
        </div>
          </div>
        </div>
        <span className="ml-auto pb-2 text-xs text-gray-500">{wordCount} words · about {pageEstimate} pages</span>
        </div>
        </div>
        ) : (
          <div className="group flex justify-center border-t border-gray-100 px-3 py-1">
            <button
              type="button"
              onClick={() => setShowToolbar(true)}
              className="flex items-center gap-1 rounded px-2 py-1 text-[10px] font-semibold text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
              title="Show formatting tools"
            >
              <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
              </svg>
              <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all group-hover:max-w-40 group-hover:opacity-100">
                Show formatting tools
              </span>
            </button>
          </div>
        )}
      </div>

      {showSupervisorCollections && (
        <div className="max-h-[45vh] overflow-y-auto border-b border-gray-200 bg-gray-50 p-3 sm:p-5">
          <p className="mx-auto mb-3 max-w-4xl text-xs text-gray-600">
            Review packs are created from saved sections. Save this section before including its latest changes.
          </p>
          <div className="mx-auto max-w-4xl">
            <SupervisorCollectionsPanel
              projectId={projectId}
              sections={reviewSections}
              creditBalance={creditBalance}
              acceptedTerms={acceptedTerms}
              onTermsRequired={onTermsRequired}
              onBalanceChanged={onBalanceChanged}
            />
          </div>
        </div>
      )}

      {showToolbar && (
      <div className="grid gap-3 border-b border-gray-200 bg-white px-3 py-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-gray-600">
          Running header
          <input
            type="text"
            maxLength={160}
            value={documentSettings.headerText}
            onChange={(event) => updateDocumentSettings((current) => ({ ...current, headerText: event.target.value }))}
            disabled={!loaded || saving}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm font-normal text-gray-900"
          />
        </label>
        <label className="text-xs font-semibold text-gray-600">
          Running footer
          <input
            type="text"
            maxLength={160}
            value={documentSettings.footerText}
            onChange={(event) => updateDocumentSettings((current) => ({ ...current, footerText: event.target.value }))}
            disabled={!loaded || saving}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm font-normal text-gray-900"
          />
        </label>
        <p className="text-xs text-gray-500 sm:col-span-2">
          Header and footer settings autosave with this section and are included in DOCX exports. Page numbers are not added automatically.
        </p>
      </div>
      )}

      {selection && !proposal && (
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 bg-white px-3 py-2">
          <span className="text-xs font-semibold text-gray-600">
            Selection: {selection.text.split(/\s+/).length} words
          </span>
          <button type="button" disabled={!loaded || saving || requestingAi || selection.text.split(/\s+/).length > 500} onClick={() => void requestHighlightQuote("quick-edit")} className="editor-tool">
            Academic edit · 2 credits
          </button>
          <label className="flex items-center gap-1 text-xs text-gray-600">
            <input
              type="checkbox"
              checked={rememberQuickEdit}
              disabled={!quickEditPreferenceLoaded}
              onChange={(event) => changeQuickEditPreference(event.target.checked)}
            />
            Skip confirmation for edits costing up to 2 credits
          </label>
          <button type="button" disabled={!loaded || saving || requestingAi || selection.text.split(/\s+/).length > 500} onClick={() => void requestHighlightQuote("similarity-polish")} className="editor-tool">
            Similarity & polish · 4 credits
          </button>
          <input
            type="text"
            value={customPrompt}
            onChange={(event) => setCustomPrompt(event.target.value)}
            placeholder="Custom instruction"
            maxLength={1_000}
            className="w-48 border border-gray-300 px-2 py-1 text-xs"
            aria-label="Custom editing instruction"
          />
          <button type="button" disabled={!loaded || saving || requestingAi || selection.text.split(/\s+/).length > 500} onClick={() => void requestHighlightQuote("custom-prompt")} className="editor-tool">
            Apply custom edit · 3
          </button>
          {selection.text.split(/\s+/).length > 500 && (
            <span className="text-xs text-amber-700">AI selections are limited to 500 words.</span>
          )}
        </div>
      )}

      {proposal && (
        <div className="border-b border-blue-200 bg-blue-50 p-4">
          <h3 className="text-sm font-bold text-blue-950">Review suggested replacement</h3>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div className="border border-red-200 bg-white p-3">
              <p className="mb-1 text-xs font-bold uppercase text-red-700">Before</p>
              <p className="whitespace-pre-wrap text-sm text-gray-700">{proposal.original}</p>
            </div>
            <div className="border border-green-200 bg-white p-3">
              <p className="mb-1 text-xs font-bold uppercase text-green-700">Suggested</p>
              <p className="whitespace-pre-wrap text-sm text-gray-800">{proposal.replacement}</p>
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setProposal(null)} className="editor-tool">Reject suggestion</button>
            <button type="button" onClick={acceptProposal} className="bg-black px-3 py-1 text-xs font-bold text-white">Accept suggestion</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
      {loading && <p className="bg-white px-4 py-2 text-center text-xs text-gray-500">Loading saved section...</p>}

      <div className="flex-1 overflow-auto p-4 sm:p-8">
        <div className="mx-auto min-h-[297mm] w-[210mm] max-w-full bg-white px-[25mm] py-[25mm] shadow-xl">
          <EditorContent
            editor={editor}
            className="[&_h1]:mb-6 [&_h1]:mt-8 [&_h1]:text-center [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-4 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-bold [&_p]:mb-3 [&_p]:text-justify [&_ul]:list-disc [&_ul]:pl-8 [&_ol]:list-decimal [&_ol]:pl-8 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-gray-400 [&_td]:p-2 [&_th]:border [&_th]:border-gray-400 [&_th]:bg-gray-100 [&_th]:p-2 [&_img]:max-w-full"
          />
        </div>
      </div>

      <div className="flex justify-end gap-3 border-t border-gray-200 bg-white p-4">
        <button type="button" onClick={() => void cancelEditing()} disabled={saving} className="rounded-lg px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-100">
          Cancel
        </button>
        <button type="button" onClick={() => void save()} disabled={!loaded || loading || saving} className="rounded-lg bg-black px-5 py-2 text-sm font-bold text-white disabled:bg-gray-400">
          {saving ? "Saving..." : "Save changes"}
        </button>
      </div>
      <OperationConfirmModal
        quote={operationQuote}
        loading={requestingAi}
        onConfirm={() => void requestHighlight()}
        onCancel={() => {
          setOperationQuote(null);
          setPendingAction(null);
          setPendingPrompt(null);
          setPendingSelection(null);
        }}
      />
    </div>
  );
}
