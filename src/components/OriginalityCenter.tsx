"use client";

import { useState, useEffect, useCallback } from "react";
import { auth, db } from "@/lib/firebase";
import { collection, getDocs, query, where } from "firebase/firestore";
import Link from "next/link";
import { onAuthStateChanged, User } from "firebase/auth";
import LoadingGame from "./LoadingGame";
import TermsConsentModal from "./TermsConsentModal";
import PaymentModal from "./PaymentModal";
import { OPERATION_TARIFFS } from "@/lib/pricing";
import { PAYMENT_PRODUCTS, type PaymentProductId } from "@/lib/payment-products";
import { readApiBody, readApiResponse } from "@/lib/client-api";

interface TurnitinData {
  studentName: string;
  overallSimilarity: number;
  aiScore: number;
  aiFlaggedSections: number;
  issues: {
    notCited: number;
    missingQuotations: number;
  };
  topSources: string[];
}

interface RemediatedFile {
  url: string;
  filename: string;
  downloaded: boolean;
  mode: "clean" | "watermarked";
}

interface InsufficientCreditsState {
  actionLabel: string;
  available: number;
  required: number;
  purchasedOnly?: boolean;
}

const MAX_TURNITIN_FILE_BYTES = 10 * 1024 * 1024;
const PASTE_MIN_CREDITS = OPERATION_TARIFFS.originalityPasteEditMin;
const REPORT_SCAN_MIN_CREDITS = OPERATION_TARIFFS.originalityReportScanMin;
const FULL_DOC_REVISION_MIN_CREDITS = OPERATION_TARIFFS.originalityFullDocRevisionMin;
const CLEAN_EXPORT_CREDITS = OPERATION_TARIFFS.originalityCleanDocxExport;

const PARSING_MESSAGES = [
  "Reading PDF structure...",
  "Extracting similarity metrics...",
  "Identifying AI footprints...",
  "Compiling originality report...",
];

function createIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `orig-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function OriginalityCenter() {
  const [user, setUser] = useState<User | null>(null);
  const [inputText, setInputText] = useState("");
  const [cleanedResults, setCleanedResults] = useState<string | null>(null);

  const [copyFeedback, setCopyFeedback] = useState(false);
  const [billingNotice, setBillingNotice] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parsingMsgIndex, setParsingMsgIndex] = useState(0);

  const [remediatingType, setRemediatingType] = useState<"academic_edit" | "citation_edit" | null>(null);
  const [exportMode, setExportMode] = useState<"clean" | "watermarked">("clean");
  const [turnitinData, setTurnitinData] = useState<TurnitinData | null>(null);

  const [remediatedFile, setRemediatedFile] = useState<RemediatedFile | null>(null);
  const [latestProjectId, setLatestProjectId] = useState<string | null>(null);

  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [purchasedCredits, setPurchasedCredits] = useState<number | null>(null);
  const [creditBalanceLoading, setCreditBalanceLoading] = useState(false);
  const [termsDialogOpen, setTermsDialogOpen] = useState(false);
  const [topUpDialogOpen, setTopUpDialogOpen] = useState(false);
  const [topUpProductId, setTopUpProductId] = useState<PaymentProductId | null>(null);
  const [insufficientPopup, setInsufficientPopup] = useState<InsufficientCreditsState | null>(null);

  const refreshCreditBalance = useCallback(async (targetUser?: User | null) => {
    const activeUser = targetUser ?? auth.currentUser;
    if (!activeUser) {
      setCreditBalance(null);
      setPurchasedCredits(null);
      return;
    }
    setCreditBalanceLoading(true);
    try {
      const idToken = await activeUser.getIdToken();
      const response = await fetch("/api/credits/balance", {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await readApiResponse<{ creditBalance: number; purchasedCredits?: number }>(
        response,
        "We couldn't load your credits. Please try again."
      );
      if (Number.isSafeInteger(data.creditBalance) && data.creditBalance >= 0) {
        setCreditBalance(data.creditBalance);
      }
      if (typeof data.purchasedCredits === "number" && data.purchasedCredits >= 0) {
        setPurchasedCredits(data.purchasedCredits);
      }
    } catch (error) {
      console.error("Failed to load credit balance:", error);
    } finally {
      setCreditBalanceLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        void refreshCreditBalance(currentUser);
        try {
          const [owned, legacy] = await Promise.all([
            getDocs(query(collection(db, "projects"), where("userId", "==", currentUser.uid))),
            getDocs(query(collection(db, "projects"), where("ownerId", "==", currentUser.uid))),
          ]);
          const projects = new Map<string, Record<string, unknown>>();
          [...owned.docs, ...legacy.docs].forEach((snapshot) => {
            projects.set(snapshot.id, snapshot.data());
          });
          const latest = Array.from(projects.entries()).sort((left, right) => {
            const leftTime = Number(
              (left[1].updatedAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
              (left[1].createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
              0
            );
            const rightTime = Number(
              (right[1].updatedAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
              (right[1].createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
              0
            );
            return rightTime - leftTime;
          })[0];
          setLatestProjectId(latest?.[0] || null);
        } catch (error) {
          console.error("Failed to find the latest research project:", error);
        }
      } else {
        setCreditBalance(null);
        setPurchasedCredits(null);
        setLatestProjectId(null);
      }
    });

    return () => unsubscribe();
  }, [refreshCreditBalance]);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isParsing) {
      interval = setInterval(() => {
        setParsingMsgIndex((prev) => (prev + 1) % PARSING_MESSAGES.length);
      }, 2500);
    } else {
      setParsingMsgIndex(0);
    }
    return () => clearInterval(interval);
  }, [isParsing]);

  const handleApiBillingError = (
    status: number,
    data: Record<string, unknown>,
    actionLabel: string,
    fallbackMessage: string,
    purchasedOnly = false
  ) => {
    if (status === 403 && data.code === "TERMS_REQUIRED") {
      setTermsDialogOpen(true);
      setErrorBanner("Please accept the Terms & Conditions to continue.");
      return true;
    }
    if (status === 402 || data.code === "INSUFFICIENT_CREDITS") {
      const available =
        typeof data.availableCredits === "number"
          ? data.availableCredits
          : purchasedOnly
            ? (purchasedCredits ?? 0)
            : (creditBalance ?? 0);
      const required =
        typeof data.requiredCredits === "number"
          ? data.requiredCredits
          : purchasedOnly
            ? FULL_DOC_REVISION_MIN_CREDITS
            : PASTE_MIN_CREDITS;
      setInsufficientPopup({ actionLabel, available, required, purchasedOnly });
      return true;
    }
    setErrorBanner(typeof data.error === "string" ? data.error : fallbackMessage);
    return false;
  };

  const handleResetWorkspace = () => {
    if (remediatedFile) {
      window.URL.revokeObjectURL(remediatedFile.url);
    }
    setRemediatedFile(null);
    setTurnitinData(null);
    setSelectedFile(null);
    setErrorBanner(null);
  };

  const handleFileChange = (file: File | null) => {
    setErrorBanner(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setErrorBanner("Please upload a valid Turnitin PDF report.");
      setSelectedFile(null);
      return;
    }
    if (file.size < 1 || file.size > MAX_TURNITIN_FILE_BYTES) {
      setErrorBanner("Turnitin PDF reports must be 10 MB or smaller.");
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleFix = async (type: "academic_edit" | "citation_edit") => {
    if (!inputText.trim()) {
      setErrorBanner("Please paste some text first.");
      return;
    }
    if (!user) {
      setErrorBanner("Please sign in to use academic text revision.");
      return;
    }
    if (creditBalance !== null && creditBalance < PASTE_MIN_CREDITS) {
      setInsufficientPopup({
        actionLabel: type === "academic_edit" ? "Academic clarity edit" : "Citation-preserving edit",
        available: creditBalance,
        required: PASTE_MIN_CREDITS,
      });
      return;
    }

    setIsProcessing(true);
    setCleanedResults(null);
    setCopyFeedback(false);
    setBillingNotice(null);
    setErrorBanner(null);

    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/rewrite", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ flaggedTexts: [inputText], type }),
      });

      const data = await readApiBody(response);
      if (!response.ok || data.error) {
        handleApiBillingError(
          response.status,
          data,
          type === "academic_edit" ? "Academic clarity edit" : "Citation-preserving edit",
          "Server processing failed."
        );
        return;
      }

      void refreshCreditBalance();

      const cleanedData = Array.isArray(data.cleanedData) ? data.cleanedData : [];
      if (data.success && cleanedData.length > 0 && typeof cleanedData[0]?.rewritten === "string") {
        setCleanedResults(cleanedData[0].rewritten);
        const unchanged = Number(data.passagesUnchanged || 0);
        setBillingNotice(
          `Charged ${data.creditsCharged} credits for ${data.passagesRevised} revised passage(s).` +
          (unchanged ? ` ${unchanged} passage(s) could not be revised and were left unchanged.` : "")
        );
      } else {
        throw new Error("Failed to parse the AI response.");
      }
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : "Error processing text. Check your connection and try again.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCopy = () => {
    if (cleanedResults) {
      navigator.clipboard.writeText(cleanedResults);
      setCopyFeedback(true);
      setTimeout(() => setCopyFeedback(false), 3000);
    }
  };

  const handleDocumentUpload = async () => {
    if (!selectedFile) {
      setErrorBanner("Please select a Turnitin PDF report first.");
      return;
    }
    if (!user) {
      setErrorBanner("Please sign in before analyzing a report.");
      return;
    }
    if (creditBalance !== null && creditBalance < REPORT_SCAN_MIN_CREDITS) {
      setInsufficientPopup({
        actionLabel: "Turnitin PDF report scan",
        available: creditBalance,
        required: REPORT_SCAN_MIN_CREDITS,
      });
      return;
    }

    setIsParsing(true);
    setTurnitinData(null);
    setBillingNotice(null);
    setErrorBanner(null);

    try {
      const idToken = await user.getIdToken();
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch("/api/parse-turnitin", {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}` },
        body: formData,
      });
      const data = await readApiBody(response);

      if (!response.ok || data.error) {
        handleApiBillingError(response.status, data, "Turnitin PDF report scan", "Failed to parse document.");
        return;
      }

      void refreshCreditBalance();

      const raw = (data.data || {}) as Record<string, unknown>;
      const rawIssues = (raw.issues || {}) as Record<string, unknown>;
      const safeData: TurnitinData = {
        studentName: typeof raw.studentName === "string" ? raw.studentName : "Student",
        overallSimilarity: Number(raw.overallSimilarity || 0),
        aiScore: Number(raw.aiScore || 0),
        aiFlaggedSections: Number(raw.aiFlaggedSections || 0),
        issues: {
          notCited: Number(rawIssues.notCited || 0),
          missingQuotations: Number(rawIssues.missingQuotations || 0),
        },
        topSources: Array.isArray(raw.topSources)
          ? raw.topSources.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : [],
      };

      setTurnitinData(safeData);
      setBillingNotice(`Charged ${data.creditsCharged} credits to analyze the report.`);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : "An error occurred while scanning the document.");
    } finally {
      setIsParsing(false);
    }
  };

  const triggerDownloadAction = (url: string, filename: string) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handlePopupDownloadNow = () => {
    if (remediatedFile) triggerDownloadAction(remediatedFile.url, remediatedFile.filename);
    setRemediatedFile((prev) => (prev ? { ...prev, downloaded: true } : null));
    setRemediatingType(null);
  };

  const handlePopupDownloadLater = () => {
    setRemediatingType(null);
  };

  const requiredPurchasedForRevision =
    exportMode === "clean"
      ? FULL_DOC_REVISION_MIN_CREDITS + CLEAN_EXPORT_CREDITS
      : FULL_DOC_REVISION_MIN_CREDITS;

  const initiateDocumentRemediation = (type: "academic_edit" | "citation_edit") => {
    if (!selectedFile) return;
    if (purchasedCredits !== null && purchasedCredits < requiredPurchasedForRevision) {
      setInsufficientPopup({
        actionLabel:
          exportMode === "clean"
            ? "Full PDF revision + Clean DOCX export"
            : "Full PDF revision",
        available: purchasedCredits,
        required: requiredPurchasedForRevision,
        purchasedOnly: true,
      });
      return;
    }
    void executeDocumentRemediation(type);
  };

  const executeDocumentRemediation = async (type: "academic_edit" | "citation_edit") => {
    setRemediatingType(type);
    setErrorBanner(null);

    try {
      if (!user) throw new Error("Please sign in before revising a document.");
      const idToken = await user.getIdToken();
      const formData = new FormData();
      formData.append("file", selectedFile!);
      formData.append("type", type);

      const aiResponse = await fetch("/api/remediate-document", {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}` },
        body: formData,
      });
      const aiData = await readApiBody(aiResponse);

      if (!aiResponse.ok || aiData.error) {
        setRemediatingType(null);
        handleApiBillingError(
          aiResponse.status,
          aiData,
          "Full PDF revision",
          "Failed to remediate the document.",
          true
        );
        return;
      }

      const compileHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      };
      if (exportMode === "clean") {
        compileHeaders["Idempotency-Key"] = createIdempotencyKey();
      }

      const compileResponse = await fetch("/api/compile-document", {
        method: "POST",
        headers: compileHeaders,
        body: JSON.stringify({
          rawText: aiData.remediatedText,
          rawTitle: `${turnitinData?.studentName || "Student"} Cleaned Research`,
          mode: exportMode,
        }),
      });

      if (!compileResponse.ok) {
        const compileData = await readApiBody(compileResponse);
        setRemediatingType(null);
        void refreshCreditBalance();
        if (compileResponse.status === 402 || compileData.code === "INSUFFICIENT_CREDITS") {
          setBillingNotice(
            `Revision completed (${aiData.creditsCharged} purchased credits charged), but clean DOCX export requires ${CLEAN_EXPORT_CREDITS} purchased credits.`
          );
          handleApiBillingError(
            compileResponse.status,
            compileData,
            "Clean DOCX export",
            "Not enough purchased credits for clean DOCX export.",
            true
          );
          return;
        }
        handleApiBillingError(compileResponse.status, compileData, "DOCX export", "Document compilation failed.", exportMode === "clean");
        return;
      }

      void refreshCreditBalance();

      setBillingNotice(
        exportMode === "clean"
          ? `Charged ${aiData.creditsCharged} credits for revision + ${CLEAN_EXPORT_CREDITS} credits for a clean DOCX export.`
          : `Charged ${aiData.creditsCharged} credits for revision. Exported as a free watermarked draft.`
      );

      const blob = await compileResponse.blob();
      const url = window.URL.createObjectURL(blob);
      const safeName = turnitinData?.studentName?.replace(/\s+/g, "_") || "Revised";
      const suffix = type === "academic_edit" ? "Academic_Edit" : "Citation_Edit";
      const modeTag = exportMode === "clean" ? "Clean" : "Draft";
      const filename = `${safeName}_${suffix}_${modeTag}.docx`;

      setRemediatedFile({ url, filename, downloaded: false, mode: exportMode });
      setTurnitinData(null);
      setSelectedFile(null);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : "An error occurred during document remediation.");
      setRemediatingType(null);
    }
  };

  const pasteInsufficient = user && creditBalance !== null && creditBalance < PASTE_MIN_CREDITS;
  const scanInsufficient = user && creditBalance !== null && creditBalance < REPORT_SCAN_MIN_CREDITS;
  const revisionPurchasedInsufficient =
    user && purchasedCredits !== null && purchasedCredits < requiredPurchasedForRevision;

  return (
    <div className="space-y-8">
      {/* Live credit bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white px-5 py-4 shadow-sm">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" aria-hidden="true" />
            {!user ? (
              <span>Sign in to view your credits and run revisions.</span>
            ) : creditBalanceLoading && creditBalance === null ? (
              <span>Loading credit balance...</span>
            ) : (
              <>
                <span>
                  Total credits:{" "}
                  <strong className="font-black text-gray-900">
                    {creditBalance !== null ? creditBalance.toLocaleString() : "—"}
                  </strong>
                </span>
                <span className="text-gray-300">|</span>
                <span>
                  Purchased:{" "}
                  <strong className="font-black text-amber-700">
                    {purchasedCredits !== null ? purchasedCredits.toLocaleString() : "—"}
                  </strong>
                </span>
              </>
            )}
          </div>
          {user && (
            <p className="pl-5 text-[11px] text-gray-500">
              Trial credits can be used for paste-text &amp; report scans. Full PDF revision &amp; clean DOCX export require purchased credits.
            </p>
          )}
        </div>
        {user && (
          <button
            type="button"
            onClick={() => setTopUpDialogOpen(true)}
            className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition-colors hover:bg-amber-600"
          >
            Buy credits
          </button>
        )}
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 text-xs font-bold uppercase tracking-wider text-red-700 hover:text-red-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {billingNotice && (
        <p role="status" className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm font-semibold text-green-800">
          {billingNotice}
        </p>
      )}

      {latestProjectId && (
        <section className="flex flex-col gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-blue-700">Return to your research</p>
            <p className="mt-1 text-sm text-blue-900">
              Open your project editor to add revised text or continue writing saved chapters.
            </p>
          </div>
          <Link
            href={`/workspace?id=${encodeURIComponent(latestProjectId)}&edit=latest`}
            className="shrink-0 rounded-xl bg-black px-5 py-3 text-center text-xs font-bold uppercase tracking-widest text-white hover:bg-gray-800"
          >
            Open research editor
          </Link>
        </section>
      )}

      {remediatingType && (
        <LoadingGame
          featureName={remediatingType === "academic_edit" ? "Academic clarity revision" : "Citation-preserving revision"}
          isComplete={remediatedFile !== null}
          onDownloadNow={handlePopupDownloadNow}
          onDownloadLater={handlePopupDownloadLater}
        />
      )}

      {/* SUCCESS DASHBOARD */}
      {remediatedFile && !remediatingType ? (
        <div className="border border-gray-300 bg-white p-12 text-center shadow-sm animate-in fade-in duration-500">
          <div className="w-24 h-24 bg-green-50 rounded-full flex items-center justify-center mx-auto mb-6">
            <svg className="w-12 h-12 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>

          <h2 className="text-3xl font-black text-gray-900 tracking-tight mb-2">
            {remediatedFile.downloaded ? "Download Successful" : "Document revision complete"}
          </h2>
          <p className="text-gray-500 mb-8 max-w-md mx-auto">
            {remediatedFile.downloaded
              ? "Your revised Microsoft Word document has been saved to your device. You can safely close this page or download it again."
              : "Your revised Word document is securely held in your browser. Download it before leaving this page."}
          </p>

          <div className="bg-gray-50 border border-gray-200 p-4 rounded-lg inline-flex items-center gap-3 mb-10 text-left">
            <svg className="w-8 h-8 text-blue-600" viewBox="0 0 24 24" fill="currentColor">
              <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z" />
            </svg>
            <div>
              <p className="text-xs font-bold text-gray-900 uppercase tracking-widest truncate max-w-[200px] sm:max-w-xs">
                {remediatedFile.filename}
              </p>
              <p className="text-[10px] text-gray-500 font-mono">
                {remediatedFile.mode === "clean" ? "Clean DOCX · Ready to submit" : "Watermarked Draft DOCX"}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-center gap-4">
            <button
              onClick={() => {
                triggerDownloadAction(remediatedFile.url, remediatedFile.filename);
                setRemediatedFile((prev) => (prev ? { ...prev, downloaded: true } : null));
              }}
              className="bg-black text-white px-8 py-4 uppercase text-xs font-bold tracking-widest hover:bg-gray-800 transition-colors shadow-md"
            >
              {remediatedFile.downloaded ? "Download Again" : "Download Document"}
            </button>
            <button
              onClick={handleResetWorkspace}
              className="bg-gray-100 text-gray-700 px-8 py-4 uppercase text-xs font-bold tracking-widest hover:bg-gray-200 transition-colors"
            >
              Review Another File
            </button>
          </div>
        </div>
      ) : (
        <div className={`space-y-8 ${remediatingType ? "hidden" : "block"}`}>
          {/* PASTE TEXT CARD */}
          <div className="border border-gray-300 bg-white p-6 shadow-sm">
            <div className="flex justify-between items-start mb-3">
              <h2 className="text-xl font-bold tracking-tight text-gray-900">Academic text review</h2>
              <span className="text-[11px] font-mono text-gray-500">
                {inputText.length.toLocaleString()} / 8,000 chars
              </span>
            </div>

            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-xs text-gray-700">
              <span>
                Cost: <strong className="text-gray-900">from {PASTE_MIN_CREDITS} credits</strong> (higher if token usage exceeds minimum · trial allowed)
              </span>
              {user && (
                <span className={pasteInsufficient ? "font-bold text-red-600" : "font-semibold text-gray-600"}>
                  Credits left: {creditBalance !== null ? creditBalance.toLocaleString() : "—"}
                </span>
              )}
            </div>

            <textarea
              className="w-full border border-gray-300 p-4 bg-gray-50 outline-none text-sm rounded-none focus:border-black resize-y min-h-[150px] mb-4"
              placeholder="Paste a passage you want to improve for clarity while preserving its meaning and citations..."
              maxLength={8000}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
            />

            {pasteInsufficient ? (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <p className="text-xs font-semibold text-amber-900">
                  You have {creditBalance} credits left. You need at least {PASTE_MIN_CREDITS} credits to revise text.
                </p>
                <button
                  type="button"
                  onClick={() => setTopUpDialogOpen(true)}
                  className="shrink-0 rounded-lg bg-black px-5 py-2.5 text-xs font-bold uppercase tracking-widest text-white hover:bg-gray-800"
                >
                  Purchase credits
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-4 mb-4">
                <button
                  onClick={() => handleFix("academic_edit")}
                  disabled={isProcessing}
                  title="Improve clarity, coherence, and academic tone while preserving meaning and citations"
                  className="flex-1 bg-black text-white px-6 py-3 text-xs font-bold uppercase tracking-widest hover:bg-gray-800 disabled:bg-gray-400 transition-colors rounded-none"
                >
                  {isProcessing ? "Processing..." : `Improve clarity · from ${PASTE_MIN_CREDITS} cr`}
                </button>
                <button
                  onClick={() => handleFix("citation_edit")}
                  disabled={isProcessing}
                  title="Tighten sentence structure while strictly protecting every in-text citation and attribution"
                  className="flex-1 bg-[#d97706] text-white px-6 py-3 text-xs font-bold uppercase tracking-widest hover:bg-[#b45309] disabled:bg-gray-400 transition-colors rounded-none"
                >
                  {isProcessing ? "Processing..." : `Preserve citations · from ${PASTE_MIN_CREDITS} cr`}
                </button>
              </div>
            )}

            {cleanedResults && (
              <div className="bg-green-50 p-6 border border-green-200 mt-6 relative animate-in fade-in duration-300">
                <h3 className="font-bold text-xs uppercase tracking-wider text-green-900 mb-2">Revised text</h3>
                <p className="text-sm text-green-900 pr-8 whitespace-pre-wrap">{cleanedResults}</p>
                <button
                  onClick={handleCopy}
                  className="absolute top-4 right-4 p-2 text-green-700 hover:text-green-900 hover:bg-green-100 transition-colors"
                  title="Copy to clipboard"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                  </svg>
                </button>
                {copyFeedback && (
                  <p className="text-[10px] font-bold uppercase tracking-widest text-green-700 mt-4 animate-in fade-in">
                    ✓ Text copied to clipboard
                  </p>
                )}
              </div>
            )}
          </div>

          {/* TURNITIN REPORT UPLOAD CARD */}
          <div className="border border-gray-300 bg-gray-50 p-8 text-center shadow-sm relative">
            <h3 className="font-bold text-lg text-gray-900 mb-2">Review a Turnitin report</h3>
            <p className="text-sm text-gray-600 mb-4 max-w-md mx-auto">
              Upload a PDF (up to 10 MB) to extract similarity metrics, AI score, top sources, and flagged passages.
            </p>

            <div className="mb-5 mx-auto max-w-md flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3.5 py-2.5 text-xs text-gray-700 text-left">
              <span>
                Scan cost: <strong className="text-gray-900">from {REPORT_SCAN_MIN_CREDITS} credits</strong> (trial allowed)
              </span>
              {user && (
                <span className={scanInsufficient ? "font-bold text-red-600" : "font-semibold text-gray-600"}>
                  Left: {creditBalance !== null ? creditBalance.toLocaleString() : "—"}
                </span>
              )}
            </div>

            <div className={`border-2 border-dashed ${selectedFile ? "border-green-500 bg-green-50" : "border-gray-400 bg-white"} p-8 mb-6 relative cursor-pointer hover:bg-gray-100 transition-colors`}>
              <input
                type="file"
                accept=".pdf"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <span className={`font-bold text-sm uppercase tracking-widest ${selectedFile ? "text-green-700" : "text-gray-700"}`}>
                {selectedFile ? selectedFile.name : "Select Turnitin PDF File"}
              </span>
              {selectedFile ? (
                <p className="text-xs text-green-700 mt-2">{(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Ready to analyze</p>
              ) : (
                <p className="text-xs text-gray-400 mt-2">PDF report only · Max 10 MB</p>
              )}
            </div>

            {scanInsufficient ? (
              <div className="mx-auto max-w-md flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-left">
                <p className="text-xs font-semibold text-amber-900">
                  You have {creditBalance} credits left. Need at least {REPORT_SCAN_MIN_CREDITS} credits to scan a report.
                </p>
                <button
                  type="button"
                  onClick={() => setTopUpDialogOpen(true)}
                  className="shrink-0 rounded-lg bg-black px-5 py-2.5 text-xs font-bold uppercase tracking-widest text-white hover:bg-gray-800"
                >
                  Purchase credits
                </button>
              </div>
            ) : (
              <button
                onClick={handleDocumentUpload}
                disabled={!selectedFile || isParsing}
                className="bg-black text-white px-8 py-3 text-xs font-bold uppercase tracking-widest hover:bg-gray-800 disabled:bg-gray-400 transition-colors rounded-none"
              >
                {isParsing ? PARSING_MESSAGES[parsingMsgIndex] : `Analyze Document · from ${REPORT_SCAN_MIN_CREDITS} cr`}
              </button>
            )}
          </div>

          {/* REPORT MODAL */}
          {turnitinData && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-in fade-in duration-300">
              <div className="bg-white border border-gray-300 max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8 shadow-2xl relative text-left">
                <button
                  onClick={() => setTurnitinData(null)}
                  className="absolute top-4 right-4 text-gray-400 hover:text-black font-bold p-2 transition-colors"
                  aria-label="Close report summary"
                >
                  ✕
                </button>

                <div className="border-b border-gray-200 pb-4 mb-5">
                  <span className="text-xs font-mono uppercase text-[#d97706] tracking-wider font-bold">Analysis Complete</span>
                  <h3 className="text-2xl font-bold tracking-tight text-gray-900 mt-1">Hello, {turnitinData.studentName || "Student"}</h3>

                  <div className="mt-2 text-sm text-gray-700 font-medium leading-relaxed">
                    {turnitinData.aiScore > 0 || turnitinData.overallSimilarity > 0 ? (
                      <p>
                        We found{" "}
                        <span className="text-red-600 font-bold">
                          {turnitinData.overallSimilarity > 0 ? `${turnitinData.overallSimilarity}% Similarity` : ""}
                        </span>
                        {turnitinData.overallSimilarity > 0 && turnitinData.aiScore > 0 ? " and " : ""}
                        <span className="text-purple-600 font-bold">
                          {turnitinData.aiScore > 0 ? `${turnitinData.aiScore}% AI` : ""}
                        </span>
                        {turnitinData.aiFlaggedSections > 0 ? ` across ${turnitinData.aiFlaggedSections} sections` : ""} in your document.
                      </p>
                    ) : (
                      <p>We have securely mapped your document framework. No major similarity detected.</p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                  <div className="bg-red-50 p-3 border border-red-100 flex flex-col justify-center">
                    <span className="block text-[10px] font-bold text-red-800 uppercase tracking-wider mb-1">Similarity</span>
                    <span className="text-xl font-bold text-red-600">{turnitinData.overallSimilarity}%</span>
                  </div>
                  <div className="bg-purple-50 p-3 border border-purple-100 flex flex-col justify-center">
                    <span className="block text-[10px] font-bold text-purple-800 uppercase tracking-wider mb-1">AI Score</span>
                    <span className="text-xl font-bold text-purple-600">{turnitinData.aiScore}%</span>
                  </div>
                  <div className="bg-orange-50 p-3 border border-orange-100 flex flex-col justify-center">
                    <span className="block text-[10px] font-bold text-orange-800 uppercase tracking-wider mb-1">Not Cited</span>
                    <span className="text-xl font-bold text-orange-600">{turnitinData.issues?.notCited || 0}</span>
                  </div>
                  <div className="bg-amber-50 p-3 border border-amber-100 flex flex-col justify-center">
                    <span className="block text-[10px] font-bold text-amber-800 uppercase tracking-wider mb-1">No Quotes</span>
                    <span className="text-xl font-bold text-amber-700">{turnitinData.issues?.missingQuotations || 0}</span>
                  </div>
                </div>

                {turnitinData.topSources.length > 0 && (
                  <div className="mb-5 border border-gray-200 bg-gray-50 p-4">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-gray-600 mb-2">Top matching sources</h4>
                    <ul className="space-y-1 text-xs text-gray-800 max-h-28 overflow-y-auto">
                      {turnitinData.topSources.map((source, idx) => (
                        <li key={`${source}-${idx}`} className="truncate">
                          • {source}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mb-4 border border-gray-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-gray-700 mb-2.5">DOCX export format</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setExportMode("clean")}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        exportMode === "clean"
                          ? "border-black bg-gray-900 text-white"
                          : "border-gray-200 bg-gray-50 text-gray-800 hover:border-gray-400"
                      }`}
                    >
                      <span className="block text-xs font-bold uppercase tracking-wider">Clean DOCX</span>
                      <span className={`block text-[11px] mt-0.5 ${exportMode === "clean" ? "text-amber-300" : "text-gray-500"}`}>
                        +{CLEAN_EXPORT_CREDITS} purchased cr · No watermark
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportMode("watermarked")}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        exportMode === "watermarked"
                          ? "border-amber-600 bg-amber-50 text-amber-950"
                          : "border-gray-200 bg-gray-50 text-gray-800 hover:border-gray-400"
                      }`}
                    >
                      <span className="block text-xs font-bold uppercase tracking-wider">Watermarked draft</span>
                      <span className="block text-[11px] mt-0.5 text-gray-500">
                        +0 credits · Free evaluation copy
                      </span>
                    </button>
                  </div>
                </div>

                {/* Upfront cost summary */}
                <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1">
                  <div className="flex items-center justify-between font-bold">
                    <span>Minimum required (purchased credits)</span>
                    <span>{requiredPurchasedForRevision} credits</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Your purchased balance</span>
                    <span className={revisionPurchasedInsufficient ? "font-bold text-red-600" : "font-semibold"}>
                      {purchasedCredits !== null ? purchasedCredits.toLocaleString() : "—"} credits
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-800 pt-1">
                    Trial credits do not apply to full PDF revision or clean DOCX export. Revision starts at {FULL_DOC_REVISION_MIN_CREDITS} credits (higher on long PDFs based on Gemini tokens).
                  </p>
                </div>

                {revisionPurchasedInsufficient ? (
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => setTopUpDialogOpen(true)}
                      className="w-full bg-black text-white font-bold py-4 uppercase text-sm tracking-wider hover:bg-gray-800 transition-colors rounded-none shadow-md"
                    >
                      Purchase credits to revise ({requiredPurchasedForRevision} needed)
                    </button>
                    <button
                      type="button"
                      onClick={() => setTurnitinData(null)}
                      className="w-full border border-gray-300 bg-white text-gray-700 font-bold py-3 uppercase text-xs tracking-wider hover:bg-gray-50 transition-colors rounded-none"
                    >
                      Close
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <button
                      onClick={() => initiateDocumentRemediation("citation_edit")}
                      className="w-full bg-black text-white font-bold py-4 flex flex-col items-center justify-center uppercase text-sm tracking-wider hover:bg-gray-800 transition-colors rounded-none shadow-md"
                    >
                      <span>Citation-preserving revision</span>
                      <span className="text-[10px] font-medium text-amber-300 normal-case tracking-normal mt-0.5">
                        From {requiredPurchasedForRevision} purchased credits
                      </span>
                    </button>
                    <button
                      onClick={() => initiateDocumentRemediation("academic_edit")}
                      className="w-full bg-[#d97706] text-white font-bold py-4 flex flex-col items-center justify-center uppercase text-sm tracking-wider hover:bg-[#b45309] transition-colors rounded-none shadow-md"
                    >
                      <span>Academic clarity revision</span>
                      <span className="text-[10px] font-medium text-amber-100 normal-case tracking-normal mt-0.5">
                        From {requiredPurchasedForRevision} purchased credits
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* INSUFFICIENT CREDITS POPUP */}
      {insufficientPopup && (
        <div
          className="fixed inset-0 z-[310] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in duration-200"
          role="dialog"
          aria-modal="true"
          aria-labelledby="orig-insufficient-title"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl border border-amber-100 animate-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-br from-amber-500 via-orange-500 to-amber-600 px-6 py-6 text-white">
              <h2 id="orig-insufficient-title" className="text-xl font-black tracking-tight">
                {insufficientPopup.purchasedOnly ? "Purchased credits required" : "Top up to continue"}
              </h2>
              <p className="mt-1 text-sm text-amber-50">
                {insufficientPopup.purchasedOnly
                  ? `Full PDF revision & clean DOCX export use purchased credits only. Top up with Etomu Pay to run ${insufficientPopup.actionLabel}.`
                  : `You need a few more credits to run ${insufficientPopup.actionLabel}.`}
              </p>
            </div>
            <div className="p-6">
              <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    {insufficientPopup.purchasedOnly ? "Purchased left" : "Available"}
                  </span>
                  <span className="mt-1 block text-2xl font-black text-gray-900">
                    {insufficientPopup.available.toLocaleString()}
                  </span>
                </div>
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-amber-700">Required</span>
                  <span className="mt-1 block text-2xl font-black text-amber-700">
                    {insufficientPopup.required.toLocaleString()}
                  </span>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setInsufficientPopup(null);
                    setTopUpDialogOpen(true);
                  }}
                  className="flex-1 rounded-xl bg-black px-5 py-3 text-xs font-bold uppercase tracking-widest text-white hover:bg-gray-800"
                >
                  Purchase credits
                </button>
                <button
                  type="button"
                  onClick={() => setInsufficientPopup(null)}
                  className="rounded-xl border border-gray-200 px-5 py-3 text-xs font-bold uppercase tracking-widest text-gray-600 hover:bg-gray-50"
                >
                  Okay
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PACKAGE SELECTOR MODAL */}
      {topUpDialogOpen && (
        <div
          className="fixed inset-0 z-[320] flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="orig-top-up-title"
        >
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="orig-top-up-title" className="text-xl font-black text-gray-900">Choose a credit package</h2>
            <p className="mt-2 text-sm text-gray-600">Credits are added only after Etomu Pay confirms your payment.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {([
                ["credit_starter", PAYMENT_PRODUCTS.credit_starter],
                ["credit_standard", PAYMENT_PRODUCTS.credit_standard],
                ["credit_plus", PAYMENT_PRODUCTS.credit_plus],
                ["credit_research", PAYMENT_PRODUCTS.credit_research],
              ] as const).map(([productId, product]) => (
                <button
                  key={productId}
                  type="button"
                  onClick={() => {
                    setTopUpDialogOpen(false);
                    setTopUpProductId(productId);
                  }}
                  className="rounded-xl border border-gray-200 p-4 text-left transition-colors hover:border-amber-500 hover:bg-amber-50"
                >
                  <span className="block text-xs font-bold uppercase tracking-wider text-gray-500">{product.name}</span>
                  <span className="mt-2 block text-lg font-black text-gray-900">{product.credits.toLocaleString()} credits</span>
                  <span className="mt-1 block text-sm font-bold text-amber-700">UGX {product.amountUgx.toLocaleString()}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setTopUpDialogOpen(false)}
              className="mt-5 w-full rounded-xl px-4 py-2 text-sm font-bold text-gray-500 hover:text-black"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ETOMU PAY MODAL */}
      {topUpProductId && (
        <PaymentModal
          productId={topUpProductId}
          description={`Purchase ${PAYMENT_PRODUCTS[topUpProductId].name}`}
          onSuccess={() => {
            setTopUpProductId(null);
            setBillingNotice("Payment confirmed! Your credit balance has been updated.");
            void refreshCreditBalance();
          }}
          onCancel={() => setTopUpProductId(null)}
        />
      )}

      {/* TERMS CONSENT MODAL */}
      <TermsConsentModal
        open={termsDialogOpen}
        onClose={() => setTermsDialogOpen(false)}
        onAccepted={() => {
          setTermsDialogOpen(false);
          setErrorBanner(null);
        }}
      />
    </div>
  );
}
