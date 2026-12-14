"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { auth } from "@/lib/firebase";
import OperationConfirmModal, { OperationQuote } from "@/components/OperationConfirmModal";
import { readApiBody, readApiResponse } from "@/lib/client-api";

type AnalysisType = "summary" | "critical-appraisal" | "synthesis-matrix" | "compliance-audit";

interface ResearchDocument {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  wordCount: number;
}

interface DocumentAnalysisPanelProps {
  projectId: string;
  sections: Array<{ key: string; label: string }>;
  guidelinesAvailable: boolean;
  acceptedTerms: boolean | null;
  onTermsRequired: () => void;
  onBalanceChanged: (balance: number) => void;
  onInsert: (sectionKey: string, text: string) => void;
}

const analysisOptions: Array<{ value: AnalysisType; label: string }> = [
  { value: "summary", label: "Quick summary" },
  { value: "critical-appraisal", label: "Critical appraisal and research gaps" },
  { value: "synthesis-matrix", label: "Synthesis matrix (2–5 documents)" },
  { value: "compliance-audit", label: "Guideline compliance audit" },
];

function resultToMarkdown(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (typeof item === "string") return `- ${item}`;
      const nested = resultToMarkdown(item, depth + 1);
      return nested.split("\n").map((line) => `- ${line}`).join("\n");
    }).join("\n");
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "title")
      .map(([key, child]) => `${"#".repeat(Math.min(depth + 2, 4))} ${key.replace(/([A-Z])/g, " $1")}\n\n${resultToMarkdown(child, depth + 1)}`)
      .join("\n\n");
  }
  return String(value ?? "");
}

export default function DocumentAnalysisPanel({
  projectId,
  sections,
  guidelinesAvailable,
  acceptedTerms,
  onTermsRequired,
  onBalanceChanged,
  onInsert,
}: DocumentAnalysisPanelProps) {
  const [documents, setDocuments] = useState<ResearchDocument[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [analysisType, setAnalysisType] = useState<AnalysisType>("summary");
  const [uploading, setUploading] = useState(false);
  const [loadingDocuments, setLoadingDocuments] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<{
    type: AnalysisType;
    result: Record<string, unknown>;
    creditsCharged: number;
  } | null>(null);
  const [insertSection, setInsertSection] = useState("");
  const [quote, setQuote] = useState<OperationQuote | null>(null);
  const [pendingDocumentIds, setPendingDocumentIds] = useState<string[]>([]);
  const [downloadingDocumentId, setDownloadingDocumentId] = useState<string | null>(null);

  const maxSelection = analysisType === "synthesis-matrix" ? 5 : 1;
  const selectedDocuments = useMemo(
    () => documents.filter((document) => selectedIds.includes(document.id)),
    [documents, selectedIds]
  );

  const loadDocuments = useCallback(async () => {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) throw new Error("Please sign in again to manage research documents.");
    const response = await fetch(`/api/documents?projectId=${encodeURIComponent(projectId)}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const data = await readApiResponse<{ documents: ResearchDocument[] }>(
      response,
      "We couldn't load your research documents. Please try again."
    );
    if (!Array.isArray(data.documents)) {
      throw new Error("Your research documents could not be displayed. Please refresh and try again.");
    }
    setDocuments(data.documents);
  }, [projectId]);

  useEffect(() => {
    let active = true;
    void loadDocuments()
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load documents.");
      })
      .finally(() => {
        if (active) setLoadingDocuments(false);
      });
    return () => { active = false; };
  }, [loadDocuments]);

  const upload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to upload a document.");
      const formData = new FormData();
      formData.append("projectId", projectId);
      formData.append("file", file);
      const response = await fetch("/api/documents", {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}` },
        body: formData,
      });
      const data = await readApiResponse<{ document: ResearchDocument }>(
        response,
        "We couldn't upload this research document. Please try again."
      );
      if (!data.document || typeof data.document.id !== "string") {
        throw new Error("The uploaded document could not be confirmed. Please refresh and try again.");
      }
      await loadDocuments();
      setSelectedIds([data.document.id]);
      setAnalysis(null);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Unable to upload this document.");
    } finally {
      setUploading(false);
    }
  };

  const removeDocument = async (documentId: string) => {
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to delete a document.");
      const response = await fetch("/api/documents", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ projectId, documentId }),
      });
      await readApiResponse<Record<string, unknown>>(
        response,
        "We couldn't delete this research document. Please try again."
      );
      setSelectedIds((ids) => ids.filter((id) => id !== documentId));
      setAnalysis(null);
      await loadDocuments();
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Unable to delete this document.");
    }
  };

  const downloadDocument = async (documentId: string) => {
    setError(null);
    setDownloadingDocumentId(documentId);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to download this document.");
      const response = await fetch(
        `/api/documents/download?projectId=${encodeURIComponent(projectId)}&documentId=${encodeURIComponent(documentId)}`,
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      if (!response.ok) {
        await readApiResponse<Record<string, unknown>>(
          response,
          "We couldn't download this research document. Please try again."
        );
      }
      const document = documents.find((item) => item.id === documentId);
      if (!document) throw new Error("The selected document is no longer available.");
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = window.document.createElement("a");
      link.href = objectUrl;
      link.download = document.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Unable to download this document.");
    } finally {
      setDownloadingDocumentId(null);
    }
  };

  const requestAnalysis = async () => {
    if (!selectedIds.length) return;
    if (acceptedTerms !== true) {
      onTermsRequired();
      return;
    }
    setError(null);
    setRunning(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to analyze documents.");
      const response = await fetch("/api/ai/analyze-document", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ projectId, analysisType, documentIds: selectedIds, quoteOnly: true }),
      });
      const data = await readApiResponse<OperationQuote>(
        response,
        "We couldn't calculate the analysis cost. Please try again."
      );
      setQuote(data as OperationQuote);
      setPendingDocumentIds([...selectedIds]);
    } catch (quoteError) {
      setError(quoteError instanceof Error ? quoteError.message : "Unable to quote this analysis.");
    } finally {
      setRunning(false);
    }
  };

  const confirmAnalysis = async () => {
    if (!quote || !pendingDocumentIds.length) return;
    setRunning(true);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to analyze documents.");
      const response = await fetch("/api/ai/analyze-document", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          projectId,
          analysisType,
          documentIds: pendingDocumentIds,
          expectedCredits: quote.requiredCredits,
        }),
      });
      const body = await readApiBody(response);
      const data = body
        ? body as {
        code?: string;
        error?: string;
        creditBalance?: number;
        analysisType: AnalysisType;
        analysis: Record<string, unknown>;
        creditsCharged: number;
        }
        : null;
      if (data?.code === "TERMS_REQUIRED") {
        onTermsRequired();
        throw new Error(data.error || "Please accept the current terms to continue.");
      }
      if (!response.ok) {
        throw new Error(
          data?.error || `We couldn't analyze this document. Please try again (HTTP ${response.status}).`
        );
      }
      if (!data) throw new Error("The document analysis response was invalid. Please try again.");
      if (Number.isSafeInteger(data.creditBalance)) onBalanceChanged(data.creditBalance);
      setAnalysis({
        type: data.analysisType,
        result: data.analysis,
        creditsCharged: data.creditsCharged,
      });
      setQuote(null);
      setInsertSection(sections.find((section) => section.key !== "guidelines")?.key || "");
    } catch (analysisError) {
      setError(analysisError instanceof Error ? analysisError.message : "Document analysis failed.");
    } finally {
      setRunning(false);
    }
  };

  const toggleDocument = (id: string) => {
    setSelectedIds((current) => current.includes(id)
      ? current.filter((selected) => selected !== id)
      : current.length < maxSelection ? [...current, id] : current);
    setAnalysis(null);
  };

  const analysisText = analysis
    ? `## ${typeof analysis.result.title === "string" ? analysis.result.title : "Document analysis"}\n\n${resultToMarkdown(analysis.result)}`
    : "";

  return (
    <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <OperationConfirmModal
        quote={quote}
        loading={running}
        onConfirm={() => void confirmAnalysis()}
        onCancel={() => setQuote(null)}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-black text-gray-900">Research document analysis</h2>
          <p className="mt-1 text-sm text-gray-600">Upload PDF, Word (.docx), or UTF-8 TXT sources, then review structured AI analysis before using it.</p>
        </div>
        <label className="inline-flex cursor-pointer items-center justify-center rounded-lg bg-black px-4 py-2 text-sm font-bold text-white hover:bg-gray-800">
          {uploading ? "Uploading..." : "Upload a document"}
          <input
            type="file"
            accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.currentTarget.value = "";
            }}
          />
        </label>
      </div>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_280px]">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Project documents</h3>
          {loadingDocuments ? <p className="mt-3 text-sm text-gray-500">Loading documents...</p> : documents.length === 0 ? (
            <p className="mt-3 rounded-lg bg-gray-50 p-4 text-sm text-gray-500">No research documents uploaded yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-100">
              {documents.map((document) => (
                <li key={document.id} className="flex items-center gap-3 p-3">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(document.id)}
                    disabled={!selectedIds.includes(document.id) && selectedIds.length >= maxSelection}
                    onChange={() => toggleDocument(document.id)}
                    aria-label={`Select ${document.name}`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-gray-900">{document.name}</p>
                    <p className="text-xs text-gray-500">{document.pageCount} pages · {document.wordCount.toLocaleString()} words</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void downloadDocument(document.id)}
                    disabled={downloadingDocumentId === document.id}
                    className="text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50"
                  >
                    {downloadingDocumentId === document.id ? "Downloading..." : "Download"}
                  </button>
                  <button type="button" onClick={() => void removeDocument(document.id)} className="text-xs font-semibold text-red-600 hover:underline">
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="space-y-3">
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-500">
            Analysis type
            <select
              value={analysisType}
              onChange={(event) => {
                const nextType = event.target.value as AnalysisType;
                setAnalysisType(nextType);
                setSelectedIds((ids) => nextType === "synthesis-matrix" ? ids : ids.slice(0, 1));
                setAnalysis(null);
              }}
              className="mt-2 block w-full rounded-lg border border-gray-300 bg-white p-3 text-sm font-medium normal-case tracking-normal text-gray-800"
            >
              {analysisOptions.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.value === "compliance-audit" && !guidelinesAvailable}
                >
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={running || selectedIds.length === 0 || (analysisType === "synthesis-matrix" && selectedIds.length < 2)}
            onClick={() => void requestAnalysis()}
            className="w-full rounded-lg bg-[#d97706] px-4 py-3 text-sm font-bold text-white hover:bg-[#b45309] disabled:bg-gray-300"
          >
            {running ? "Working..." : "Review analysis cost"}
          </button>
          {analysisType === "synthesis-matrix" && selectedIds.length < 2 && (
            <p className="text-xs text-gray-500">Select at least two sources for synthesis.</p>
          )}
        </div>
      </div>

      {analysis && (
        <div className="mt-6 border-t border-gray-200 pt-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-bold text-gray-900">Analysis result · review before use</h3>
              <p className="mt-1 text-xs text-gray-500">Charged {analysis.creditsCharged} credits from Gemini token usage.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={insertSection}
                onChange={(event) => setInsertSection(event.target.value)}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              >
                {sections.filter((section) => section.key !== "guidelines").map((section) => (
                  <option key={section.key} value={section.key}>{section.label}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!insertSection}
                onClick={() => onInsert(insertSection, analysisText)}
                className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-bold hover:bg-gray-50 disabled:opacity-50"
              >
                Open editor to insert
              </button>
            </div>
          </div>
          <pre className="mt-3 max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-sm leading-6 text-gray-800">
            {JSON.stringify(analysis.result, null, 2)}
          </pre>
        </div>
      )}
    </section>
  );
}
