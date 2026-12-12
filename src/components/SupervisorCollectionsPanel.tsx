"use client";

import { useCallback, useEffect, useState } from "react";
import { auth } from "@/lib/firebase";
import OperationConfirmModal, { OperationQuote } from "@/components/OperationConfirmModal";
import { OPERATION_TARIFFS } from "@/lib/pricing";
import { readApiBody, readApiResponse } from "@/lib/client-api";

type CollectionStatus = "draft" | "submitted" | "in_review" | "reviewed";

interface CollectionSummary {
  id: string;
  name: string;
  status: CollectionStatus;
  sectionCount: number;
}

interface CollectionSection {
  key: string;
  title: string;
  contentText: string;
  contentTextTruncated?: boolean;
  version: number;
}

interface FeedbackItem {
  id: string;
  sectionKey: string | null;
  comment: string;
  status: "open" | "resolved";
}

interface CollectionDetail extends CollectionSummary {
  notes: string;
  summary: string;
  sections: CollectionSection[];
  feedbackItems: FeedbackItem[];
}

interface SupervisorCollectionsPanelProps {
  projectId: string;
  sections: Array<{ key: string; label: string }>;
  creditBalance: number | null;
  acceptedTerms: boolean | null;
  onTermsRequired: () => void;
  onBalanceChanged: (balance: number) => void;
}

const statuses: Array<{ value: CollectionStatus; label: string }> = [
  { value: "draft", label: "Draft" },
  { value: "submitted", label: "Submitted for review" },
  { value: "in_review", label: "In review" },
  { value: "reviewed", label: "Reviewed" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCollectionDetail(value: unknown): value is CollectionDetail {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.status === "string" &&
    typeof value.notes === "string" &&
    typeof value.summary === "string" &&
    Array.isArray(value.sections) &&
    Array.isArray(value.feedbackItems);
}

export default function SupervisorCollectionsPanel({
  projectId,
  sections,
  creditBalance,
  acceptedTerms,
  onTermsRequired,
  onBalanceChanged,
}: SupervisorCollectionsPanelProps) {
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [summary, setSummary] = useState("");
  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [feedbackSection, setFeedbackSection] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportQuote, setExportQuote] = useState<OperationQuote | null>(null);

  const apiRequest = useCallback(async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) throw new Error("Please sign in again to manage supervisor collections.");
    const response = await fetch(url, {
      ...init,
      headers: { ...(init?.headers || {}), Authorization: `Bearer ${idToken}` },
    });
    return readApiResponse<T>(
      response,
      "We couldn't complete that review-pack request. Your research is saved; please try again."
    );
  }, []);

  const loadCollections = useCallback(async () => {
    const data = await apiRequest<{ collections: CollectionSummary[] }>(
      `/api/collections?projectId=${encodeURIComponent(projectId)}`
    );
    if (!Array.isArray(data.collections)) throw new Error("We couldn't display your review packs. Please refresh and try again.");
    setCollections(data.collections);
  }, [apiRequest, projectId]);

  const loadDetail = useCallback(async (collectionId: string) => {
    const data = await apiRequest<{ collection: CollectionDetail }>(
      `/api/collections?projectId=${encodeURIComponent(projectId)}&collectionId=${encodeURIComponent(collectionId)}`
    );
    if (!isCollectionDetail(data.collection)) {
      throw new Error("We couldn't display this review pack. Please refresh and try again.");
    }
    setDetail(data.collection);
  }, [apiRequest, projectId]);

  useEffect(() => {
    let active = true;
    void loadCollections()
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load collections.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [loadCollections]);

  const refreshSelected = async () => {
    await loadCollections();
    if (selectedId) await loadDetail(selectedId);
  };

  const createCollection = async (event: React.FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setError(null);
    try {
      const data = await apiRequest<{ collection: { id: string } }>("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, name, notes, summary, sectionKeys: selectedSections }),
      });
      if (typeof data.collection?.id !== "string") {
        throw new Error("The review pack could not be confirmed. Please refresh and try again.");
      }
      setName("");
      setNotes("");
      setSummary("");
      setSelectedSections([]);
      setSelectedId(data.collection.id);
      await loadCollections();
      await loadDetail(data.collection.id);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create collection.");
    } finally {
      setWorking(false);
    }
  };

  const updateCollection = async (input: Record<string, unknown>) => {
    if (!selectedId) return false;
    setWorking(true);
    setError(null);
    try {
      await apiRequest("/api/collections", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, collectionId: selectedId, ...input }),
      });
      await refreshSelected();
      return true;
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Unable to update collection.");
      return false;
    } finally {
      setWorking(false);
    }
  };

  const addFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!feedback.trim()) return;
    const updated = await updateCollection({
      action: "add-feedback",
      comment: feedback,
      ...(feedbackSection && { sectionKey: feedbackSection }),
    });
    if (!updated) return;
    setFeedback("");
    setFeedbackSection("");
  };

  const downloadBundle = async (mode: "watermarked" | "clean") => {
    if (!selectedId) return;
    if (mode === "clean" && acceptedTerms !== true) {
      onTermsRequired();
      return;
    }
    if (mode === "clean" && creditBalance === null) {
      setError("Credit balance is unavailable. Refresh your balance before requesting a clean export.");
      return;
    }
    setWorking(true);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to export this collection.");
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      };
      if (mode === "clean") headers["Idempotency-Key"] = crypto.randomUUID();
      const response = await fetch("/api/collections/export", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId, collectionId: selectedId, mode }),
      });
      if (!response.ok) {
        const data = await readApiBody(response);
        if (data?.code === "TERMS_REQUIRED") onTermsRequired();
        throw new Error(
          typeof data?.error === "string"
            ? data.error
            : `We couldn't export this review pack. Please try again (HTTP ${response.status}).`
        );
      }
      const balance = Number(response.headers.get("X-Credit-Balance"));
      if (Number.isSafeInteger(balance)) onBalanceChanged(balance);
      const blob = await response.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `${(detail?.name || "Supervisor_Collection").replace(/[^\w .()-]/g, "_")}.docx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(objectUrl);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export this review pack.");
    } finally {
      setWorking(false);
    }
  };

  const requestCleanExport = () => {
    if (acceptedTerms !== true) {
      onTermsRequired();
      return;
    }
    if (creditBalance === null) {
      setError("Credit balance is unavailable. Refresh your balance before requesting a clean export.");
      return;
    }
    setExportQuote({
      operation: "collection-export",
      action: "Clean supervisor review-pack export",
      requiredCredits: OPERATION_TARIFFS.cleanFullDocumentExport,
      currentBalance: creditBalance,
      remainingBalance: Math.max(0, creditBalance - OPERATION_TARIFFS.cleanFullDocumentExport),
    });
  };

  return (
    <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <OperationConfirmModal
        quote={exportQuote}
        loading={working}
        onConfirm={() => {
          setExportQuote(null);
          void downloadBundle("clean");
        }}
        onCancel={() => setExportQuote(null)}
      />
      <div>
        <h2 className="text-lg font-black text-gray-900">Share chapters with your supervisor</h2>
        <p className="mt-1 text-sm text-gray-600">
          First save chapters, then create a review pack here. Included chapter text is saved as a snapshot.
        </p>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError(null);
              setLoading(true);
              void loadCollections()
                .catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Unable to load review packs."))
                .finally(() => setLoading(false));
            }}
            className="font-bold underline"
          >
            Try again
          </button>
        </p>
      )}

      <form onSubmit={(event) => void createCollection(event)} className="mt-5 grid gap-3 rounded-xl bg-gray-50 p-4">
        <label className="text-sm font-bold text-gray-800">
          1. Name this review pack
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example, Chapter 1 draft"
            className="mt-2 block w-full rounded-lg border border-gray-300 bg-white p-3 text-sm font-normal text-gray-800"
          />
        </label>
        <fieldset>
          <legend className="text-sm font-bold text-gray-800">2. Choose saved chapters to include (up to 20)</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {sections.length === 0 && (
              <span className="text-sm text-gray-600">
                Save a chapter in the editor first. It will appear here.
              </span>
            )}
            {sections.map((section) => (
              <label key={section.key} className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={selectedSections.includes(section.key)}
                  disabled={!selectedSections.includes(section.key) && selectedSections.length >= 20}
                  onChange={() => setSelectedSections((current) => current.includes(section.key)
                    ? current.filter((key) => key !== section.key)
                    : [...current, section.key])}
                />
                {section.label}
              </label>
            ))}
          </div>
        </fieldset>
        <details className="rounded-lg border border-gray-200 bg-white p-3">
          <summary className="cursor-pointer text-sm font-semibold text-gray-700">Add optional summary or notes</summary>
          <div className="mt-3 grid gap-3">
            <label className="text-sm font-medium text-gray-700">
              Summary to include
              <textarea
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                maxLength={10_000}
                rows={2}
                placeholder="Add a short summary for your supervisor."
                className="mt-2 block w-full rounded-lg border border-gray-300 p-3 text-sm"
              />
            </label>
            <label className="text-sm font-medium text-gray-700">
              What should your supervisor focus on?
              <textarea
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                maxLength={5_000}
                rows={2}
                placeholder="Optional feedback request."
                className="mt-2 block w-full rounded-lg border border-gray-300 p-3 text-sm"
              />
            </label>
          </div>
        </details>
        <button
          type="submit"
          disabled={working || !name.trim() || selectedSections.length === 0}
          className="justify-self-start rounded-lg bg-black px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
        >
          {working ? "Creating..." : "3. Create review pack"}
        </button>
      </form>

      <div className="mt-5 grid gap-5 lg:grid-cols-[250px_1fr]">
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-500">
            Saved review packs
            <select
              value={selectedId}
              onChange={(event) => {
                const id = event.target.value;
                setSelectedId(id);
                setDetail(null);
                if (id) {
                  setError(null);
                  void loadDetail(id).catch((loadError) =>
                    setError(loadError instanceof Error ? loadError.message : "Unable to load this collection.")
                  );
                }
              }}
              className="mt-2 block w-full rounded-lg border border-gray-300 bg-white p-3 text-sm font-medium normal-case tracking-normal text-gray-800"
            >
              <option value="">{loading ? "Loading..." : "Choose a review pack"}</option>
              {collections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name} · {collection.status.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
        </div>

        {detail && (
          <div className="min-w-0">
            <div className="flex flex-col gap-3 border-b border-gray-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-bold text-gray-900">{detail.name}</h3>
                <p className="text-xs text-gray-500">{detail.sections.length} saved chapters included</p>
              </div>
              <select
                value={detail.status}
                disabled={working}
                onChange={(event) => void updateCollection({ action: "set-status", status: event.target.value })}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                aria-label="Collection review status"
              >
                {statuses.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
              </select>
            </div>
            {detail.notes && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><strong>Revision notes:</strong> {detail.notes}</p>}
            {detail.summary && <p className="mt-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-900"><strong>Summary:</strong> {detail.summary}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={working} onClick={() => void downloadBundle("watermarked")} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-bold hover:bg-gray-50 disabled:opacity-50">
                Export watermarked · Free
              </button>
              <button type="button" disabled={working} onClick={requestCleanExport} className="rounded-lg bg-black px-3 py-2 text-sm font-bold text-white hover:bg-gray-800 disabled:bg-gray-300">
                Export clean · {OPERATION_TARIFFS.cleanFullDocumentExport} credits
              </button>
            </div>
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-bold text-gray-700">View included chapters</summary>
              <div className="mt-2 max-h-80 space-y-3 overflow-auto">
                {detail.sections.map((section) => (
                  <article key={section.key} className="rounded-lg border border-gray-100 p-3">
                    <h4 className="text-sm font-bold text-gray-900">{section.title} · v{section.version || 0}</h4>
                    <pre className="mt-2 whitespace-pre-wrap text-xs leading-5 text-gray-600">{section.contentText}</pre>
                    {section.contentTextTruncated && <p className="mt-2 text-xs text-gray-500">Preview shortened; the DOCX export contains the full immutable editor snapshot.</p>}
                  </article>
                ))}
              </div>
            </details>

            <div className="mt-5">
              <h4 className="text-sm font-bold text-gray-900">Supervisor feedback</h4>
              <form onSubmit={(event) => void addFeedback(event)} className="mt-2 grid gap-2 sm:grid-cols-[180px_1fr_auto]">
                <select
                  value={feedbackSection}
                  onChange={(event) => setFeedbackSection(event.target.value)}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                  aria-label="Feedback section"
                >
                  <option value="">General feedback</option>
                  {detail.sections.map((section) => <option key={section.key} value={section.key}>{section.title}</option>)}
                </select>
                <input
                  value={feedback}
                  onChange={(event) => setFeedback(event.target.value)}
                  maxLength={5_000}
                  placeholder="Add supervisor feedback or revision note"
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                />
                <button type="submit" disabled={working || !feedback.trim()} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-bold disabled:opacity-50">
                  Add feedback
                </button>
              </form>
              <ul className="mt-3 space-y-2">
                {detail.feedbackItems.map((item) => (
                  <li key={item.id} className="flex items-start gap-3 rounded-lg bg-gray-50 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap text-sm text-gray-800">{item.comment}</p>
                      <p className="mt-1 text-xs text-gray-500">
                        {detail.sections.find((section) => section.key === item.sectionKey)?.title || "General"} · {item.status}
                      </p>
                    </div>
                    {item.status === "open" && (
                      <button type="button" disabled={working} onClick={() => void updateCollection({ action: "resolve-feedback", feedbackId: item.id })} className="shrink-0 text-xs font-bold text-green-700 hover:underline">
                        Resolve
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
