"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Extension, Node, type Editor, type JSONContent } from "@tiptap/core";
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
import {
  DEFAULT_DOCUMENT_SETTINGS,
  parseDocumentSettings,
  type DocumentSettings,
} from "@/lib/document-settings";
import { getEditorShapeSvg, isEditorShape, type EditorShape } from "@/lib/editor-shapes";
import { OPERATION_TARIFFS } from "@/lib/pricing";
import OperationConfirmModal, { type OperationQuote } from "@/components/OperationConfirmModal";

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
  creditBalance?: number | null;
  onBalanceChanged?: (newBalance: number) => void;
  onTermsRequired?: () => void;
  onPurchaseCredits?: () => void;
  onSectionSaved: (sectionKey: string, contentText: string) => void;
  onExport: () => void;
  onClose: () => void;
}

type RibbonTab = "formatting" | "tools" | "ai";
type HighlightAction = "quick-edit" | "similarity-polish" | "custom-prompt";

interface SelectionSnapshot {
  sectionKey: string;
  from: number;
  to: number;
  text: string;
}

interface PendingAiRequest {
  quote: OperationQuote;
  action: HighlightAction;
  label: string;
  prompt: string | null;
  selection: SelectionSnapshot;
}

interface AiProposal {
  label: string;
  sectionKey: string;
  from: number;
  to: number;
  original: string;
  replacement: string;
}

interface AiPreset {
  id: string;
  label: string;
  action: HighlightAction;
  credits: number;
  prompt?: string;
  description: string;
}

const AI_PRESETS: AiPreset[] = [
  {
    id: "humanize",
    label: "Humanize",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Humanize this passage so it reads naturally, smoothly, and engagingly with varied sentence rhythm while keeping its academic tone, factual meaning, and all citations.",
    description: "Make tone sound natural and readable",
  },
  {
    id: "rewrite",
    label: "Rewrite",
    action: "quick-edit",
    credits: OPERATION_TARIFFS.quickHighlightEdit,
    description: "Improve clarity, flow, and academic tone",
  },
  {
    id: "paraphrase",
    label: "Paraphrase",
    action: "similarity-polish",
    credits: OPERATION_TARIFFS.similarityAndAiPolish,
    description: "Fresh phrasing while preserving meaning and citations",
  },
  {
    id: "formalize",
    label: "Formalize",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Rewrite this passage in a more formal, scholarly academic style while keeping its meaning and all citations.",
    description: "Elevate to formal academic register",
  },
  {
    id: "simplify",
    label: "Simplify",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Simplify this passage so it is clearer and easier to read while keeping its meaning and all citations.",
    description: "Make complex sentences clearer",
  },
  {
    id: "expand",
    label: "Expand",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Expand and elaborate slightly on this passage with clearer academic flow and explanation without inventing facts or citations.",
    description: "Add clarity and detail without inventing facts",
  },
  {
    id: "shorten",
    label: "Shorten",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Condense this passage to be more concise while preserving all key points, meaning, and citations.",
    description: "Tighten wording and remove filler",
  },
  {
    id: "grammar",
    label: "Fix Grammar",
    action: "custom-prompt",
    credits: OPERATION_TARIFFS.customHighlightPrompt,
    prompt:
      "Fix grammar, spelling, punctuation, and awkward phrasing only, keeping the original voice, meaning, and citations.",
    description: "Correct grammar and punctuation only",
  },
];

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

interface SectionEditorBlockProps {
  projectId: string;
  section: FullDocumentSectionInput;
  isLoadingSettings: boolean;
  documentSettings: DocumentSettings;
  onRegisterEditor: (sectionKey: string, editor: Editor | null) => void;
  onRegisterContainer: (sectionKey: string, el: HTMLElement | null) => void;
  onFocusSection: (sectionKey: string, editor: Editor) => void;
  onSectionUpdate: (sectionKey: string, wordCount: number) => void;
  onSelectionChange: (selection: SelectionSnapshot | null, sectionKey: string) => void;
  onDocumentSettingsLoaded: (settings: DocumentSettings) => void;
}

function SectionEditorBlock({
  projectId,
  section,
  isLoadingSettings,
  documentSettings,
  onRegisterEditor,
  onRegisterContainer,
  onFocusSection,
  onSectionUpdate,
  onSelectionChange,
  onDocumentSettingsLoaded,
}: SectionEditorBlockProps) {
  const [, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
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
    content: plainTextToEditorDocument(section.text),
    editorProps: {
      attributes: {
        class: "min-h-[120px] w-full focus:outline-none prose max-w-none",
      },
    },
    onFocus: ({ editor: instance }) => {
      onFocusSection(section.key, instance);
    },
    onUpdate: ({ editor: instance }) => {
      if (hydratingRef.current) return;
      onSectionUpdate(section.key, countWords(instance.getText()));
    },
    onSelectionUpdate: ({ editor: instance }) => {
      const { from, to } = instance.state.selection;
      const text = instance.state.doc.textBetween(from, to, "\n").trim();
      if (text) {
        onSelectionChange({ sectionKey: section.key, from, to, text }, section.key);
      } else {
        onSelectionChange(null, section.key);
      }
      onFocusSection(section.key, instance);
    },
  });

  useEffect(() => {
    onRegisterEditor(section.key, editor);
    return () => {
      onRegisterEditor(section.key, null);
    };
  }, [editor, onRegisterEditor, section.key]);

  useEffect(() => {
    if (!editor) return;
    let cancelled = false;

    const loadSaved = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          setLoading(false);
          return;
        }
        const response = await fetch(
          `/api/sections?projectId=${encodeURIComponent(projectId)}&sectionKey=${encodeURIComponent(section.key)}`,
          { headers: { Authorization: `Bearer ${idToken}` } }
        );
        if (!response.ok) {
          setLoading(false);
          return;
        }
        const data = await readApiResponse<{
          contentJson?: JSONContent | null;
          documentSettings?: unknown;
        }>(response, "Unable to load this section.");
        if (cancelled) return;

        if (isLoadingSettings && data.documentSettings) {
          const parsedSettings = parseDocumentSettings(data.documentSettings);
          if (parsedSettings) onDocumentSettingsLoaded(parsedSettings);
        }

        if (data.contentJson && data.contentJson.type === "doc") {
          hydratingRef.current = true;
          editor.commands.setContent(data.contentJson, false);
          hydratingRef.current = false;
          onSectionUpdate(section.key, countWords(editor.getText()));
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Could not load saved formatting.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadSaved();
    return () => {
      cancelled = true;
    };
    // Intentionally load each section once on mount so edits are never overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, projectId, section.key]);

  return (
    <section
      ref={(el) => onRegisterContainer(section.key, el)}
      data-section-key={section.key}
      onClick={() => {
        if (editor) onFocusSection(section.key, editor);
      }}
      className="scroll-mt-6 w-full max-w-[210mm] min-h-[297mm] bg-white shadow-lg ring-1 ring-gray-300 flex flex-col px-6 py-10 sm:px-[20mm] sm:py-[20mm]"
    >
      {documentSettings.headerText && (
        <div className="mb-6 border-b border-gray-200 pb-2 text-center text-xs text-gray-500 select-none">
          {documentSettings.headerText}
        </div>
      )}

      {loadError && (
        <div className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] text-red-700">
          {loadError}
        </div>
      )}

      <div className="flex-1">
        <EditorContent editor={editor} />
      </div>

      {documentSettings.footerText && (
        <div className="mt-8 border-t border-gray-200 pt-2 text-center text-xs text-gray-500 select-none">
          {documentSettings.footerText}
        </div>
      )}
    </section>
  );
}

export default function FullDocumentEditor({
  projectId,
  projectTitle,
  sections,
  initialSectionKey,
  creditBalance = null,
  onBalanceChanged,
  onTermsRequired,
  onPurchaseCredits,
  onSectionSaved,
  onExport,
  onClose,
}: FullDocumentEditorProps) {
  const [activeKey, setActiveKey] = useState<string>(
    initialSectionKey && sections.some((s) => s.key === initialSectionKey)
      ? initialSectionKey
      : sections[0]?.key ?? ""
  );
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [, setToolbarTick] = useState(0);
  const [activeTab, setActiveTab] = useState<RibbonTab | null>("formatting");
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
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [documentSettings, setDocumentSettings] = useState<DocumentSettings>(DEFAULT_DOCUMENT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [dirtyKeys, setDirtyKeys] = useState<Record<string, boolean>>({});
  const [sectionWords, setSectionWords] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const section of sections) {
      initial[section.key] = countWords(section.text);
    }
    return initial;
  });

  // AI highlight editing state
  const [selection, setSelection] = useState<SelectionSnapshot | null>(null);
  const [customAiPrompt, setCustomAiPrompt] = useState("");
  const [quotingAi, setQuotingAi] = useState(false);
  const [runningAi, setRunningAi] = useState(false);
  const [pendingAi, setPendingAi] = useState<PendingAiRequest | null>(null);
  const [aiProposal, setAiProposal] = useState<AiProposal | null>(null);
  const [localInsufficient, setLocalInsufficient] = useState<{ required: number; available: number } | null>(null);

  const editorsRef = useRef<Map<string, Editor>>(new Map());
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const activeKeyRef = useRef(activeKey);
  useEffect(() => {
    activeKeyRef.current = activeKey;
  }, [activeKey]);

  const registerEditor = useCallback((sectionKey: string, instance: Editor | null) => {
    if (instance) {
      editorsRef.current.set(sectionKey, instance);
      if (sectionKey === activeKeyRef.current) {
        setActiveEditor(instance);
      }
    } else {
      editorsRef.current.delete(sectionKey);
    }
  }, []);

  const registerContainer = useCallback((sectionKey: string, el: HTMLElement | null) => {
    sectionRefs.current[sectionKey] = el;
  }, []);

  const handleFocusSection = useCallback((sectionKey: string, instance: Editor) => {
    setActiveKey(sectionKey);
    setActiveEditor(instance);
    setToolbarTick((t) => t + 1);
  }, []);

  const handleSectionUpdate = useCallback((sectionKey: string, wordCount: number) => {
    setSectionWords((prev) => (prev[sectionKey] === wordCount ? prev : { ...prev, [sectionKey]: wordCount }));
    setDirtyKeys((prev) => (prev[sectionKey] ? prev : { ...prev, [sectionKey]: true }));
    setStatusMessage(null);
  }, []);

  const handleSelectionChange = useCallback((nextSelection: SelectionSnapshot | null, sectionKey: string) => {
    if (nextSelection) {
      setSelection(nextSelection);
    } else {
      setSelection((prev) => (prev?.sectionKey === sectionKey ? null : prev));
    }
  }, []);

  const handleDocumentSettingsLoaded = useCallback((settings: DocumentSettings) => {
    setDocumentSettings(settings);
    setSettingsLoaded(true);
  }, []);

  // Scroll to initialSectionKey once mounted if provided
  useEffect(() => {
    if (!initialSectionKey) return;
    const timer = window.setTimeout(() => {
      sectionRefs.current[initialSectionKey]?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [initialSectionKey]);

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
  const selectedWordCount = selection ? countWords(selection.text) : 0;

  useEffect(() => {
    if (dirtyCount === 0) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirtyCount]);

  const scrollToSection = (sectionKey: string) => {
    setActiveKey(sectionKey);
    const instance = editorsRef.current.get(sectionKey);
    if (instance) setActiveEditor(instance);
    sectionRefs.current[sectionKey]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const toggleTab = (tab: RibbonTab) => {
    setActiveTab((current) => (current === tab ? null : tab));
  };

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
    const key = activeKeyRef.current;
    const instance = key ? editorsRef.current.get(key) : null;
    if (!instance || saving || !key) return;
    setSaving(true);
    setError(null);
    try {
      await saveSingleSection(key, instance.getJSON());
      setStatusMessage("Section saved");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this section.");
    } finally {
      setSaving(false);
    }
  }, [saveSingleSection, saving]);

  const handleSaveAll = useCallback(async () => {
    if (saving) return;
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
      for (const key of keysToSave) {
        const instance = editorsRef.current.get(key);
        if (!instance) continue;
        await saveSingleSection(key, instance.getJSON());
      }
      setStatusMessage(`Saved ${keysToSave.length} ${keysToSave.length === 1 ? "section" : "sections"}`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save all sections.");
    } finally {
      setSaving(false);
    }
  }, [dirtyKeys, saveSingleSection, saving]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSaveActive();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setActiveTab("tools");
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
    if (!activeEditor) return;
    activeEditor.chain().focus().updateAttributes("paragraph", { [attribute]: value }).run();
    activeEditor.chain().focus().updateAttributes("heading", { [attribute]: value }).run();
    setToolbarTick((t) => t + 1);
  };

  const addImage = () => {
    if (!activeEditor) return;
    try {
      const url = new URL(imageUrl.trim());
      if (url.protocol !== "https:") {
        setError("Only HTTPS image URLs can be embedded.");
        return;
      }
      activeEditor.chain().focus().setImage({ src: url.href }).run();
      setImageUrl("");
      setError(null);
    } catch {
      setError("Enter a valid HTTPS image URL.");
    }
  };

  const insertShape = (shape: EditorShape) => {
    activeEditor?.chain().focus().insertContent({ type: "shape", attrs: { shape } }).run();
  };

  const handleReplaceAll = () => {
    if (!findQuery) return;
    let totalMatches = 0;
    for (const [key, instance] of Array.from(editorsRef.current.entries())) {
      const counter = { count: 0 };
      const updated = replaceTextInJson(instance.getJSON(), findQuery, replaceQuery, matchCase, counter);
      if (counter.count > 0) {
        totalMatches += counter.count;
        instance.commands.setContent(updated, true);
        setDirtyKeys((prev) => ({ ...prev, [key]: true }));
        setSectionWords((prev) => ({ ...prev, [key]: countWords(instance.getText()) }));
      }
    }
    if (totalMatches === 0) {
      setFindNotice("No matches found in the document.");
      return;
    }
    setFindNotice(`Replaced ${totalMatches} ${totalMatches === 1 ? "match" : "matches"} across the document.`);
  };

  const handleRequestAi = async (
    action: HighlightAction,
    label: string,
    prompt?: string
  ) => {
    if (!selection || !selection.text.trim()) {
      setError("Highlight some text in the document first, then pick an AI tool.");
      return;
    }
    if (selectedWordCount > 500) {
      setError("AI highlight tools support up to 500 words at a time. Select a shorter passage.");
      return;
    }
    if (action === "custom-prompt" && (!prompt || !prompt.trim())) {
      setError("Enter a custom instruction before running Custom Request.");
      return;
    }
    setError(null);
    setLocalInsufficient(null);
    setQuotingAi(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before using AI tools.");
      const response = await fetch("/api/credits/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          operation: "highlight-edit",
          projectId,
          chapterKey: selection.sectionKey,
          highlightAction: action,
          wordCount: selectedWordCount,
          ...(action === "custom-prompt" && prompt ? { prompt: prompt.trim() } : {}),
        }),
      });
      const quote = await readApiResponse<OperationQuote>(
        response,
        "We couldn't calculate the AI edit cost. Please try again."
      );
      setPendingAi({
        quote: { ...quote, action: `${label} · ${selectedWordCount} words` },
        action,
        label,
        prompt: action === "custom-prompt" && prompt ? prompt.trim() : null,
        selection,
      });
    } catch (quoteError) {
      setError(quoteError instanceof Error ? quoteError.message : "Unable to calculate credit cost.");
    } finally {
      setQuotingAi(false);
    }
  };

  const handleConfirmAi = async () => {
    if (!pendingAi || runningAi) return;
    setRunningAi(true);
    setError(null);
    setLocalInsufficient(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before using AI tools.");
      const response = await fetch("/api/ai/highlight", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          projectId,
          sectionKey: pendingAi.selection.sectionKey,
          selectedText: pendingAi.selection.text,
          action: pendingAi.action,
          expectedCredits: pendingAi.quote.requiredCredits,
          ...(pendingAi.action === "custom-prompt" && pendingAi.prompt
            ? { prompt: pendingAi.prompt }
            : {}),
        }),
      });
      const data = (await readApiBody(response)) || {};
      if (data.code === "TERMS_REQUIRED") {
        setPendingAi(null);
        onTermsRequired?.();
        return;
      }
      if (response.status === 402) {
        setPendingAi(null);
        setLocalInsufficient({
          required: pendingAi.quote.requiredCredits,
          available: typeof data.availableCredits === "number"
            ? data.availableCredits
            : (creditBalance ?? pendingAi.quote.currentBalance),
        });
        return;
      }
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `We couldn't complete this AI edit (HTTP ${response.status}).`
        );
      }
      if (typeof data.creditBalance === "number") {
        onBalanceChanged?.(data.creditBalance);
      }
      if (typeof data.replacement !== "string" || !data.replacement.trim()) {
        throw new Error("The AI did not return a valid replacement.");
      }
      setAiProposal({
        label: pendingAi.label,
        sectionKey: pendingAi.selection.sectionKey,
        from: pendingAi.selection.from,
        to: pendingAi.selection.to,
        original: pendingAi.selection.text,
        replacement: data.replacement,
      });
      setPendingAi(null);
      setStatusMessage(`${pendingAi.label} ready to apply`);
    } catch (aiError) {
      setPendingAi(null);
      setError(aiError instanceof Error ? aiError.message : "Unable to run AI edit.");
    } finally {
      setRunningAi(false);
    }
  };

  const handleApplyProposal = () => {
    if (!aiProposal) return;
    const targetEditor = editorsRef.current.get(aiProposal.sectionKey);
    if (!targetEditor) {
      setError("Could not find the target section editor.");
      return;
    }
    targetEditor
      .chain()
      .focus()
      .insertContentAt({ from: aiProposal.from, to: aiProposal.to }, aiProposal.replacement)
      .run();
    setDirtyKeys((prev) => ({ ...prev, [aiProposal.sectionKey]: true }));
    setSectionWords((prev) => ({
      ...prev,
      [aiProposal.sectionKey]: countWords(targetEditor.getText()),
    }));
    setStatusMessage(`${aiProposal.label} applied (unsaved)`);
    setAiProposal(null);
    setSelection(null);
  };

  const handleClose = () => {
    if (saving || runningAi) return;
    if (dirtyCount > 0) {
      const shouldClose = window.confirm(
        `You have ${dirtyCount} unsaved ${dirtyCount === 1 ? "section" : "sections"}. Close without saving?`
      );
      if (!shouldClose) return;
    }
    onClose();
  };

  const isInTable = Boolean(activeEditor?.isActive("table"));

  return (
    <div className="fixed inset-0 z-[120] flex flex-col bg-gray-100 text-gray-900">
      {/* Compact top title bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white px-3 py-1.5 shadow-sm">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setSidebarOpen((open) => !open)}
            title={sidebarOpen ? "Hide Document Outline sidebar to expand your writing area." : "Show Document Outline sidebar to jump quickly to any section."}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-[11px] font-bold text-gray-700 hover:bg-gray-50"
            aria-label={sidebarOpen ? "Hide document outline" : "Show document outline"}
          >
            {sidebarOpen ? "Hide Outline" : "Outline"}
          </button>
          <div className="min-w-0">
            <p className="truncate text-xs font-black text-gray-900">
              {projectTitle || "Full Document Studio"}
            </p>
            <p className="truncate text-[10px] text-gray-500">
              {activeSection?.label || "Full Document"} · {totalWords.toLocaleString()} words · ~{totalPages} pages
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            role="status"
            title="Current save status — use Save section or Save all to keep your changes."
            className={`hidden min-w-[7rem] text-right text-[11px] font-semibold tabular-nums sm:inline ${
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
                  ? `${dirtyCount} unsaved`
                  : "All saved"}
          </span>

          <button
            type="button"
            onClick={() => void handleSaveActive()}
            disabled={!activeEditor || saving || !dirtyKeys[activeKey]}
            title="Save Section (Ctrl+S) — Save changes in the currently active section."
            className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-[11px] font-bold text-gray-900 hover:bg-gray-50 disabled:opacity-40"
          >
            Save section
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAll()}
            disabled={saving || dirtyCount === 0}
            title="Save All — Save every section that has unsaved edits."
            className="rounded-md bg-black px-2.5 py-1 text-[11px] font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
          >
            {saving ? "Saving..." : `Save all${dirtyCount > 0 ? ` (${dirtyCount})` : ""}`}
          </button>
          <button
            type="button"
            onClick={onExport}
            title="Export Document — Download your compiled research paper as a Word (.docx) file."
            className="rounded-md bg-[#d97706] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#b45309]"
          >
            Export
          </button>
          <button
            type="button"
            onClick={handleClose}
            title="Close Studio — Return to the workspace overview."
            className="rounded-md border border-gray-200 px-2 py-1 text-[11px] font-bold text-gray-600 hover:border-red-300 hover:text-red-700"
          >
            Close ✕
          </button>
        </div>
      </header>

      {/* Microsoft Word-style collapsible Ribbon Tab strip */}
      <div className="shrink-0 border-b border-gray-200 bg-white">
        <div className="flex items-center justify-between gap-2 px-3">
          <div className="flex items-center gap-0.5" role="tablist" aria-label="Editor ribbon tabs">
            {(
              [
                { id: "formatting", label: "Formatting", tip: "Formatting — Fonts, sizes, bold/italic/underline, headings, lists, alignment, spacing, and indents. Click again to hide." },
                { id: "tools", label: "Tools", tip: "Tools — Undo/Redo, tables, shapes, dividers, page breaks, Find & Replace, headers/footers, images, and zoom. Click again to hide." },
                { id: "ai", label: "AI Tools", tip: "AI Tools — Humanize, rewrite, paraphrase, formalize, simplify, expand, shorten, fix grammar, or run a custom instruction on highlighted text (uses credits). Click again to hide." },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => toggleTab(tab.id)}
                  title={tab.tip}
                  className={`relative px-3.5 py-1.5 text-xs font-bold transition-colors ${
                    selected
                      ? tab.id === "ai"
                        ? "border-b-2 border-[#d97706] text-[#b45309] bg-amber-50/60"
                        : "border-b-2 border-black text-black bg-gray-50"
                      : "border-b-2 border-transparent text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                  }`}
                >
                  {tab.label}
                  {tab.id === "ai" && selectedWordCount > 0 && (
                    <span className="ml-1.5 rounded-full bg-amber-200 px-1.5 py-0.5 text-[9px] font-black text-amber-950">
                      {selectedWordCount}w
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-[10px] text-gray-500">
            {creditBalance !== null && (
              <span
                title="Your current available credit balance for AI tools and clean exports."
                className="font-bold text-gray-700 tabular-nums"
              >
                {creditBalance} credits
              </span>
            )}
            <button
              type="button"
              onClick={() => setActiveTab((curr) => (curr ? null : "formatting"))}
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-gray-500 hover:bg-gray-100 hover:text-gray-800"
              title={activeTab ? "Hide Ribbon — Collapse the toolbar for more writing space." : "Show Ribbon — Expand the toolbar to access formatting, tools, and AI actions."}
            >
              {activeTab ? "▲ Hide" : "▼ Show"}
            </button>
          </div>
        </div>

        {/* Formatting Tab Panel */}
        {activeTab === "formatting" && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-gray-100 bg-gray-50/70 px-3 py-1.5">
            <select
              value={fontFamily}
              onChange={(event) => {
                setFontFamily(event.target.value);
                if (event.target.value && activeEditor) {
                  activeEditor.chain().focus().setFontFamily(event.target.value).run();
                }
              }}
              aria-label="Font family"
              title="Font — Pick a typeface for the selected text."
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
                activeEditor?.chain().focus().setMark("textStyle", { fontSize: event.target.value || null }).run();
              }}
              aria-label="Font size"
              title="Font Size — Change the size of the selected text (10–36 pt)."
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Size</option>
              {[10, 11, 12, 14, 16, 18, 24, 36].map((size) => (
                <option key={size} value={`${size}pt`}>{size} pt</option>
              ))}
            </select>
            <span className="mx-0.5 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button
              type="button"
              onClick={() => {
                activeEditor?.chain().focus().toggleBold().run();
                setToolbarTick((t) => t + 1);
              }}
              title="Bold (Ctrl+B) — Make the selected text bold."
              className={`editor-tool font-bold ${activeEditor?.isActive("bold") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}
            >
              B
            </button>
            <button
              type="button"
              onClick={() => {
                activeEditor?.chain().focus().toggleItalic().run();
                setToolbarTick((t) => t + 1);
              }}
              title="Italic (Ctrl+I) — Italicize the selected text."
              className={`editor-tool italic ${activeEditor?.isActive("italic") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}
            >
              I
            </button>
            <button
              type="button"
              onClick={() => {
                activeEditor?.chain().focus().toggleUnderline().run();
                setToolbarTick((t) => t + 1);
              }}
              title="Underline (Ctrl+U) — Underline the selected text."
              className={`editor-tool underline ${activeEditor?.isActive("underline") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}
            >
              U
            </button>
            <button
              type="button"
              onClick={() => {
                activeEditor?.chain().focus().toggleStrike().run();
                setToolbarTick((t) => t + 1);
              }}
              title="Strikethrough — Cross out text by drawing a line through it."
              className={`editor-tool line-through ${activeEditor?.isActive("strike") ? "border-black bg-gray-900 text-white hover:bg-gray-800" : ""}`}
            >
              S
            </button>
            <button
              type="button"
              onClick={() => activeEditor?.chain().focus().unsetAllMarks().clearNodes().run()}
              className="editor-tool"
              title="Clear Formatting — Remove all styles from the selected text, leaving plain text."
            >
              Clear
            </button>
            <span className="mx-0.5 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => activeEditor?.chain().focus().setParagraph().run()} title="Normal Text — Format the current block as a regular body paragraph." className={`editor-tool ${activeEditor?.isActive("paragraph") ? "border-black bg-gray-200 font-bold" : ""}`}>P</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().toggleHeading({ level: 1 }).run()} title="Heading 1 — Use for main chapter or major section titles." className={`editor-tool ${activeEditor?.isActive("heading", { level: 1 }) ? "border-black bg-gray-200 font-bold" : ""}`}>H1</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().toggleHeading({ level: 2 }).run()} title="Heading 2 — Use for secondary section headings." className={`editor-tool ${activeEditor?.isActive("heading", { level: 2 }) ? "border-black bg-gray-200 font-bold" : ""}`}>H2</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().toggleHeading({ level: 3 }).run()} title="Heading 3 — Use for subsection headings." className={`editor-tool ${activeEditor?.isActive("heading", { level: 3 }) ? "border-black bg-gray-200 font-bold" : ""}`}>H3</button>
            <span className="mx-0.5 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => activeEditor?.chain().focus().toggleBulletList().run()} title="Bullets — Create a bulleted list." className={`editor-tool ${activeEditor?.isActive("bulletList") ? "border-black bg-gray-200 font-bold" : ""}`}>Bullets</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().toggleOrderedList().run()} title="Numbering — Create a numbered list." className={`editor-tool ${activeEditor?.isActive("orderedList") ? "border-black bg-gray-200 font-bold" : ""}`}>Numbered</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().toggleBlockquote().run()} title="Block Quote — Indent and style the selected text as a quotation." className={`editor-tool ${activeEditor?.isActive("blockquote") ? "border-black bg-gray-200 font-bold" : ""}`}>Quote</button>
            <span className="mx-0.5 h-4 w-px bg-gray-200" aria-hidden="true" />

            <button type="button" onClick={() => activeEditor?.chain().focus().setTextAlign("left").run()} title="Align Left — Align content with the left margin." className={`editor-tool ${activeEditor?.isActive({ textAlign: "left" }) ? "border-black bg-gray-200 font-bold" : ""}`}>Left</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().setTextAlign("center").run()} title="Center — Center content on the page." className={`editor-tool ${activeEditor?.isActive({ textAlign: "center" }) ? "border-black bg-gray-200 font-bold" : ""}`}>Center</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().setTextAlign("right").run()} title="Align Right — Align content with the right margin." className={`editor-tool ${activeEditor?.isActive({ textAlign: "right" }) ? "border-black bg-gray-200 font-bold" : ""}`}>Right</button>
            <button type="button" onClick={() => activeEditor?.chain().focus().setTextAlign("justify").run()} title="Justify — Distribute text evenly between both margins." className={`editor-tool ${activeEditor?.isActive({ textAlign: "justify" }) ? "border-black bg-gray-200 font-bold" : ""}`}>Justify</button>

            <select
              value={lineSpacing}
              onChange={(event) => {
                setLineSpacing(event.target.value);
                if (event.target.value) updateParagraphFormatting("lineSpacing", Number(event.target.value));
              }}
              aria-label="Line spacing"
              title="Line Spacing — Adjust the vertical space between lines of text."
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
              title="First-Line Indent — Indent the first line of the paragraph (0 to 2 inches)."
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">Indent</option>
              <option value="0">0 in</option>
              <option value="0.5">0.5 in</option>
              <option value="1">1 in</option>
              <option value="1.5">1.5 in</option>
              <option value="2">2 in</option>
            </select>
          </div>
        )}

        {/* Tools Tab Panel */}
        {activeTab === "tools" && (
          <div className="border-t border-gray-100 bg-gray-50/70 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" disabled={saving || !activeEditor?.can().undo()} onClick={() => activeEditor?.chain().focus().undo().run()} className="editor-tool" title="Undo (Ctrl+Z) — Revert your last action in this section.">Undo</button>
              <button type="button" disabled={saving || !activeEditor?.can().redo()} onClick={() => activeEditor?.chain().focus().redo().run()} className="editor-tool" title="Redo (Ctrl+Y) — Reapply the action you just undid.">Redo</button>
              <span className="mx-0.5 h-4 w-px bg-gray-200" aria-hidden="true" />

              <button type="button" onClick={() => activeEditor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} title="Insert Table — Add a 3×3 table with a header row." className="editor-tool">+ Table</button>
              {isInTable && (
                <>
                  <button type="button" onClick={() => activeEditor?.chain().focus().addRowAfter().run()} title="Add Row — Insert a new row below the cursor." className="editor-tool">+ Row</button>
                  <button type="button" onClick={() => activeEditor?.chain().focus().deleteRow().run()} title="Delete Row — Remove the current row from the table." className="editor-tool">− Row</button>
                  <button type="button" onClick={() => activeEditor?.chain().focus().addColumnAfter().run()} title="Add Column — Insert a new column to the right." className="editor-tool">+ Col</button>
                  <button type="button" onClick={() => activeEditor?.chain().focus().deleteColumn().run()} title="Delete Column — Remove the current column." className="editor-tool">− Col</button>
                  <button type="button" onClick={() => activeEditor?.chain().focus().deleteTable().run()} title="Delete Table — Remove the entire table." className="editor-tool text-red-700">Del Table</button>
                </>
              )}
              <select
                defaultValue=""
                onChange={(event) => {
                  if (isEditorShape(event.target.value)) insertShape(event.target.value);
                  event.target.value = "";
                }}
                aria-label="Insert shape"
                title="Shapes — Insert a rectangle, oval, line, or arrow diagram shape."
                className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
              >
                <option value="">Shape</option>
                <option value="rectangle">Rectangle</option>
                <option value="ellipse">Oval</option>
                <option value="line">Line</option>
                <option value="arrow">Arrow</option>
              </select>
              <button type="button" onClick={() => activeEditor?.chain().focus().setHorizontalRule().run()} title="Horizontal Divider — Insert a thin line across the page." className="editor-tool">Divider</button>
              <button type="button" onClick={() => activeEditor?.chain().focus().insertContent({ type: "pageBreak" }).run()} title="Page Break — Start the following content on a new page when exported." className="editor-tool">Page break</button>
              <button type="button" onClick={() => setShowFindReplace((open) => !open)} title="Find & Replace (Ctrl+F) — Search and replace words across the entire document." className={`editor-tool ${showFindReplace ? "border-black bg-gray-200 font-bold" : ""}`}>Find & Replace</button>
              <button type="button" onClick={() => setShowHeaderFooter((open) => !open)} title="Header / Footer — Edit the running header and footer shown at the top and bottom of every page." className={`editor-tool ${showHeaderFooter ? "border-black bg-gray-200 font-bold" : ""}`}>Header / Footer</button>

              <div className="ml-auto flex items-center gap-1.5">
                <input
                  type="url"
                  value={imageUrl}
                  onChange={(event) => setImageUrl(event.target.value)}
                  placeholder="HTTPS image URL"
                  aria-label="Image URL"
                  title="Image URL — Paste an HTTPS image URL to embed in your document (use Firebase Storage URLs for Word export)."
                  className="w-36 rounded border border-gray-300 bg-white px-2 py-1 text-xs"
                />
                <button type="button" disabled={!imageUrl.trim()} onClick={addImage} title="Insert Image — Embed the pasted HTTPS image at the cursor." className="editor-tool">Add image</button>
                <select
                  value={String(zoom)}
                  onChange={(event) => setZoom(Number(event.target.value))}
                  aria-label="Zoom level"
                  title="Zoom — Adjust how large the document pages appear on screen."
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
              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-gray-200 pt-2">
                <input
                  type="text"
                  value={findQuery}
                  onChange={(event) => {
                    setFindQuery(event.target.value);
                    setFindNotice(null);
                  }}
                  placeholder="Find across document..."
                  className="w-48 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs"
                />
                <input
                  type="text"
                  value={replaceQuery}
                  onChange={(event) => setReplaceQuery(event.target.value)}
                  placeholder="Replace with..."
                  className="w-48 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs"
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
              <div className="mt-2 grid gap-3 border-t border-gray-200 pt-2 sm:grid-cols-2">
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
                    className="mt-1 w-full rounded border border-gray-300 bg-white px-2 py-1 text-xs font-normal"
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
                    className="mt-1 w-full rounded border border-gray-300 bg-white px-2 py-1 text-xs font-normal"
                  />
                </label>
              </div>
            )}
          </div>
        )}

        {/* AI Tools Tab Panel */}
        {activeTab === "ai" && (
          <div className="border-t border-amber-100 bg-amber-50/40 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {AI_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={quotingAi || runningAi || !selection || selectedWordCount > 500}
                    onClick={() => void handleRequestAi(preset.action, preset.label, preset.prompt)}
                    title={`${preset.description} (${preset.credits} credits)`}
                    className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-gray-900 shadow-sm hover:border-[#d97706] hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {preset.label}
                    <span className="ml-1 text-[10px] font-semibold text-[#b45309]">
                      {preset.credits} cr
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                {selection ? (
                  <span
                    className={`rounded-full px-2 py-0.5 font-semibold ${
                      selectedWordCount > 500
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-900"
                    }`}
                  >
                    {selectedWordCount} / 500 words selected
                  </span>
                ) : (
                  <span className="text-gray-500">Highlight text in any section to enable AI tools</span>
                )}
                {onPurchaseCredits && (
                  <button
                    type="button"
                    onClick={onPurchaseCredits}
                    title="Buy Credits — Top up your account to run more AI edits and clean Word exports."
                    className="rounded-md bg-[#d97706] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#b45309]"
                  >
                    Buy credits
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={1000}
                value={customAiPrompt}
                onChange={(event) => setCustomAiPrompt(event.target.value)}
                title="Custom AI Instruction — Tell the AI exactly how to revise the highlighted passage."
                placeholder="Custom AI request (e.g., Make this sound more confident, add a transition sentence...)"
                className="min-w-[260px] flex-1 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs focus:border-[#d97706] focus:outline-none"
              />
              <button
                type="button"
                disabled={
                  quotingAi ||
                  runningAi ||
                  !selection ||
                  selectedWordCount > 500 ||
                  !customAiPrompt.trim()
                }
                onClick={() => void handleRequestAi("custom-prompt", "Custom Request", customAiPrompt)}
                title={`Run Custom Request (${OPERATION_TARIFFS.customHighlightPrompt} credits) — Revise the highlighted text using your custom instruction above.`}
                className="rounded-md bg-black px-3 py-1 text-xs font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
              >
                {quotingAi ? "Checking..." : runningAi ? "Running..." : `Run custom (${OPERATION_TARIFFS.customHighlightPrompt} cr)`}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Inline AI Suggestion Review Bar */}
      {aiProposal && (
        <div className="shrink-0 border-b border-amber-300 bg-amber-50 px-4 py-3">
          <div className="mx-auto max-w-4xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-black text-amber-950">
                {aiProposal.label} suggestion ready
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAiProposal(null)}
                  className="rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-bold text-gray-700 hover:bg-gray-50"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={handleApplyProposal}
                  className="rounded bg-[#d97706] px-3 py-1 text-xs font-bold text-white hover:bg-[#b45309]"
                >
                  Apply to document
                </button>
              </div>
            </div>
            <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded border border-gray-200 bg-white p-2 text-gray-600 line-clamp-4">
                <span className="mb-1 block text-[10px] font-bold uppercase text-gray-400">Original</span>
                {aiProposal.original}
              </div>
              <div className="rounded border border-amber-300 bg-white p-2 text-gray-900 line-clamp-4">
                <span className="mb-1 block text-[10px] font-bold uppercase text-[#b45309]">Suggested</span>
                {aiProposal.replacement}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Insufficient Credits Banner */}
      {localInsufficient && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-100 px-4 py-2 text-xs text-amber-950">
          <span>
            Not enough credits for this AI edit. Required: <strong>{localInsufficient.required}</strong> · Available: <strong>{localInsufficient.available}</strong>
          </span>
          <div className="flex items-center gap-2">
            {onPurchaseCredits && (
              <button
                type="button"
                onClick={() => {
                  setLocalInsufficient(null);
                  onPurchaseCredits();
                }}
                className="rounded bg-[#d97706] px-2.5 py-1 font-bold text-white hover:bg-[#b45309]"
              >
                Purchase credits
              </button>
            )}
            <button
              type="button"
              onClick={() => setLocalInsufficient(null)}
              className="rounded border border-amber-400 bg-white px-2.5 py-1 font-bold text-amber-900 hover:bg-amber-50"
            >
              Okay
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="flex shrink-0 items-center justify-between border-b border-red-200 bg-red-50 px-4 py-1.5 text-xs font-semibold text-red-800">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="ml-3 font-bold text-red-600 hover:text-red-900">
            ✕
          </button>
        </div>
      )}

      {/* Main layout: Outline (scroll-to-section) + Continuous Whole Document */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <aside className="flex w-60 shrink-0 flex-col border-r border-gray-200 bg-white">
            <div className="border-b border-gray-100 px-3 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">Document Outline</p>
              <p className="mt-0.5 text-[11px] text-gray-500">
                Click any section to jump there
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
                    onClick={() => scrollToSection(section.key)}
                    title={`Jump to ${section.label} (Page ${index + 1})`}
                    className={`mb-1 flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      isActive
                        ? "bg-amber-50 text-amber-950 ring-1 ring-amber-400"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="block truncate text-xs font-bold">
                        {index + 1}. {section.label}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-gray-500 tabular-nums">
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
            <div className="border-t border-gray-100 bg-gray-50 px-3 py-2 text-[10px] text-gray-600">
              <p className="font-bold text-gray-800">Shortcuts</p>
              <p className="mt-0.5">Ctrl+S: Save section · Ctrl+F: Find</p>
            </div>
          </aside>
        )}

        <main ref={scrollContainerRef} className="flex-1 overflow-y-auto bg-gray-200 p-4 sm:p-8">
          <div
            className="flex flex-col items-center gap-8"
            style={{
              transform: zoom !== 100 ? `scale(${zoom / 100})` : undefined,
              transformOrigin: "top center",
              marginBottom: zoom > 100 ? `${(zoom - 100) * 1.6}px` : undefined,
            }}
          >
            {sections.map((section, index) => (
              <SectionEditorBlock
                key={section.key}
                projectId={projectId}
                section={section}
                isLoadingSettings={!settingsLoaded && index === 0}
                documentSettings={documentSettings}
                onRegisterEditor={registerEditor}
                onRegisterContainer={registerContainer}
                onFocusSection={handleFocusSection}
                onSectionUpdate={handleSectionUpdate}
                onSelectionChange={handleSelectionChange}
                onDocumentSettingsLoaded={handleDocumentSettingsLoaded}
              />
            ))}
          </div>
        </main>
      </div>

      <footer className="flex shrink-0 items-center justify-between border-t border-gray-200 bg-white px-4 py-1 text-[11px] text-gray-600">
        <span
          title="Current page section and total word count across your document."
          className="tabular-nums"
        >
          Page {Math.max(1, sections.findIndex((s) => s.key === activeKey) + 1)} of {sections.length} · Section: {activeWordCount.toLocaleString()} words · Total: {totalWords.toLocaleString()} words (~{totalPages} print pages)
        </span>
        <span title="Hover any tab or tool above to see what it does.">
          Print Preview Layout · Manual Save
        </span>
      </footer>

      <OperationConfirmModal
        quote={pendingAi?.quote ?? null}
        loading={runningAi}
        onConfirm={() => void handleConfirmAi()}
        onCancel={() => {
          if (!runningAi) setPendingAi(null);
        }}
      />
    </div>
  );
}
