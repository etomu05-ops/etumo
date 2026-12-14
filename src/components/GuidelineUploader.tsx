"use client";

import React, { useState } from "react";
import { auth } from "@/lib/firebase";
import OperationConfirmModal, { OperationQuote } from "@/components/OperationConfirmModal";
import { readApiResponse } from "@/lib/client-api";
import { getFormattingSummary, getSafeFormattingRules } from "@/lib/guidelines-profile";

interface GuidelineUploaderProps {
  projectId: string;
  onComplete: () => void;
  onBeforeUpload: () => boolean;
  onTermsRequired: () => void;
}

interface GuidelinesProfilePreview {
  formattingSummary: string;
  citationStyle?: string;
  complianceRules?: string[];
  sections: Array<{
    id: string;
    title: string;
    targetWordCount?: number | { min?: number; max?: number };
  }>;
}

function parseProfilePreview(value: unknown): GuidelinesProfilePreview | null {
  const formatRules = (rules: unknown): string | null => {
    if (typeof rules === "string") return rules;
    const formatting = getSafeFormattingRules(rules);
    return formatting ? getFormattingSummary(formatting) : null;
  };
  const formattingSummary =
    typeof value === "object" && value !== null && "formattingRules" in value
      ? formatRules(value.formattingRules)
      : null;
  if (
    typeof value !== "object" ||
    value === null ||
    formattingSummary === null ||
    !("sections" in value) ||
    !Array.isArray(value.sections)
  ) {
    return null;
  }

  const sections: GuidelinesProfilePreview["sections"] = [];
  for (const section of value.sections) {
    if (
      typeof section !== "object" ||
      section === null ||
      !("id" in section) ||
      typeof section.id !== "string" ||
      !("title" in section) ||
      typeof section.title !== "string"
    ) {
      return null;
    }

    let targetWordCount: GuidelinesProfilePreview["sections"][number]["targetWordCount"];
    if ("targetWordCount" in section && section.targetWordCount !== undefined) {
      const target = section.targetWordCount;
      if (typeof target === "number" && Number.isSafeInteger(target) && target > 0 && target <= 4_000) {
        targetWordCount = target;
      } else if (
        typeof target === "object" &&
        target !== null &&
        !Array.isArray(target) &&
        ("min" in target || "max" in target)
      ) {
        const min = "min" in target ? target.min : undefined;
        const max = "max" in target ? target.max : undefined;
        const validCount = (count: unknown) =>
          count === undefined ||
          (typeof count === "number" && Number.isSafeInteger(count) && count > 0 && count <= 4_000);
        if (!validCount(min) || !validCount(max) || (min !== undefined && max !== undefined && min > max)) {
          return null;
        }
        targetWordCount = {
          ...(min !== undefined && { min }),
          ...(max !== undefined && { max }),
        };
      } else {
        return null;
      }
    }
    sections.push({
      id: section.id,
      title: section.title,
      ...(targetWordCount !== undefined && { targetWordCount }),
    });
  }

  let complianceRules: string[] | undefined;
  if ("complianceRules" in value) {
    if (
      !Array.isArray(value.complianceRules) ||
      value.complianceRules.length > 50 ||
      !value.complianceRules.every(
        (rule) => typeof rule === "string" && rule.trim().length > 0 && rule.length <= 500
      )
    ) {
      return null;
    }
    complianceRules = value.complianceRules;
  }

  return {
    formattingSummary,
    ...(("citationStyle" in value) && typeof value.citationStyle === "string" && {
      citationStyle: value.citationStyle,
    }),
    ...(complianceRules && { complianceRules }),
    sections,
  };
}

export default function GuidelineUploader({
  projectId,
  onComplete,
  onBeforeUpload,
  onTermsRequired,
}: GuidelineUploaderProps) {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [creditsCharged, setCreditsCharged] = useState<number | null>(null);
  const [profilePreview, setProfilePreview] = useState<GuidelinesProfilePreview | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quote, setQuote] = useState<OperationQuote | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);

  const requestUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    if (!onBeforeUpload()) return;

    setLoadingQuote(true);
    setErrorMsg(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to upload guidelines.");

      const response = await fetch("/api/credits/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ operation: "guideline-parse", projectId }),
      });
      const data = await readApiResponse<OperationQuote>(
        response,
        "We couldn't calculate the guideline setup cost. Please try again."
      );
      setQuote(data as OperationQuote);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Unable to calculate the operation cost.");
    } finally {
      setLoadingQuote(false);
    }
  };

  const executeUpload = async (expectedCredits: number) => {
    if (!file) return;
    setQuote(null);
    setLoading(true);
    setErrorMsg(null);
    setSuccess(false);

    const formData = new FormData();
    formData.append("file", file);
    formData.append("projectId", projectId);
    formData.append("expectedCredits", String(expectedCredits));

    let succeeded = false;
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to upload guidelines.");

      const res = await fetch("/api/guidelines", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: formData,
      });

      const body: unknown = await res.json().catch(() => null);
      const data = typeof body === "object" && body !== null && !Array.isArray(body)
        ? body as {
          code?: string;
          error?: string;
          success?: boolean;
          guidelinesProfile?: unknown;
          creditsCharged?: number;
        }
        : null;
      if (data?.code === "TERMS_REQUIRED") {
        onTermsRequired();
        return;
      }
      if (!res.ok) {
        throw new Error(
          data?.error || `We couldn't process your guidelines. Please try again (HTTP ${res.status}).`
        );
      }
      const parsedProfile = parseProfilePreview(data?.guidelinesProfile);
      if (data?.success && parsedProfile) {
        succeeded = true;
        setProfilePreview(parsedProfile);
        setCreditsCharged(data.creditsCharged ?? null);
        setSuccess(true);
        setLoading(false);
      } else {
        throw new Error(data?.error || "The guidelines could not be processed. Please check the file and try again.");
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "We couldn't process your guidelines. Please try again.");
    } finally {
      if (!succeeded) setLoading(false);
    }
  };

  return (
    <div className="border border-gray-200 bg-white p-6 sm:p-8 rounded-xl shadow-sm mb-6 w-full max-w-xl mx-auto">
      <div className="mb-6 border-b border-gray-100 pb-4">
        <h2 className="text-xl font-bold tracking-tight text-gray-900">Configure Institutional Guidelines</h2>
        <p className="text-sm text-gray-500 mt-1">
          Upload your university&apos;s research manual. The AI will adapt the workspace to match your faculty&apos;s exact rules.
        </p>
      </div>

      {errorMsg && (
        <div className="mb-6 border-l-4 border-red-500 bg-red-50 p-4 text-red-700 text-sm font-bold rounded-r-lg animate-in fade-in">
          {errorMsg}
        </div>
      )}

      {success && profilePreview ? (
        <div className="space-y-5">
          <div className="rounded-lg border border-green-200 bg-green-50 p-4">
            <h3 className="font-bold text-green-900">Institutional structure applied</h3>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-green-950">
              {profilePreview.sections.map((section) => (
                <li key={section.id}>
                  {section.title}
                  {section.targetWordCount !== undefined && (
                    <span className="text-green-800">
                      {" "}— target{" "}
                      {typeof section.targetWordCount === "number"
                        ? section.targetWordCount
                        : `${section.targetWordCount.min ?? "?"}–${section.targetWordCount.max ?? "?"}`}{" "}
                      words
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
          <p className="text-sm text-gray-600">
            {profilePreview.formattingSummary}
            {profilePreview.citationStyle && ` Citation style: ${profilePreview.citationStyle}.`}
          </p>
          {creditsCharged !== null && (
            <p className="text-xs font-semibold text-gray-500">
              Charged {creditsCharged} credits from Gemini token usage.
            </p>
          )}
          {profilePreview.complianceRules && profilePreview.complianceRules.length > 0 && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-4">
              <h3 className="text-sm font-bold text-blue-900">Institutional compliance requirements</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-blue-900">
                {profilePreview.complianceRules.map((rule, index) => <li key={`${index}-${rule}`}>{rule}</li>)}
              </ul>
            </div>
          )}
          <button
            type="button"
            onClick={onComplete}
            className="w-full rounded-xl bg-black py-3 font-bold text-white transition-colors hover:bg-gray-800"
          >
            Continue to Workspace
          </button>
        </div>
      ) : (
      <form onSubmit={requestUpload} className="flex flex-col gap-5">
        <div className={`border-2 border-dashed p-8 text-center rounded-xl transition-all cursor-pointer relative ${
          file ? "border-black bg-gray-50" : "border-gray-300 bg-gray-50 hover:bg-gray-100 hover:border-gray-400"
        }`}>
          <input 
            type="file" 
            accept=".pdf, .docx, .txt, image/png, image/jpeg, image/webp"
            onChange={(e) => {
              const selectedFile = e.target.files?.[0] || null;
              if (selectedFile && selectedFile.size > 20 * 1024 * 1024) {
                setFile(null);
                setErrorMsg("The guideline file must be 20 MB or smaller.");
                e.target.value = "";
                return;
              }
              if (
                selectedFile &&
                !["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain", "image/png", "image/jpeg", "image/webp"].includes(selectedFile.type) &&
                !selectedFile.name.toLowerCase().endsWith(".docx")
              ) {
                setFile(null);
                setErrorMsg("Upload a PDF, DOCX, TXT, PNG, JPEG, or WebP guideline file.");
                e.target.value = "";
                return;
              }
              setFile(selectedFile);
              setErrorMsg(null);
            }}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            required
            disabled={loading || loadingQuote || success}
          />
          <div className="flex flex-col items-center justify-center gap-2">
            <svg className={`w-8 h-8 ${file ? "text-black" : "text-gray-400"}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" /></svg>
            <span className={`font-bold ${file ? "text-black" : "text-gray-600"}`}>
              {file ? file.name : "Drag & Drop Document Here"}
            </span>
            {!file && <span className="text-xs text-gray-400 font-medium">Supports PDF, DOCX, TXT, and Images</span>}
          </div>
        </div>

        <button
          type="submit"
          disabled={loading || loadingQuote || !file || success}
          className={`font-bold py-4 rounded-xl uppercase tracking-widest text-sm transition-all shadow-md flex items-center justify-center gap-2 ${
            success 
              ? "bg-[#34A853] text-white" 
              : "bg-black text-white hover:bg-gray-800 disabled:bg-gray-300 disabled:text-gray-500"
          }`}
        >
          {success ? (
            <>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
              Configured Successfully!
            </>
          ) : loading || loadingQuote ? (
             <>
               <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
               {loadingQuote ? "Checking Cost..." : "Extracting Rules..."}
             </>
          ) : (
            "Apply Faculty Structure"
          )}
        </button>
      </form>
      )}
      <OperationConfirmModal
        quote={quote}
        onConfirm={() => {
          if (quote) void executeUpload(quote.requiredCredits);
        }}
        onCancel={() => setQuote(null)}
      />
    </div>
  );
}
