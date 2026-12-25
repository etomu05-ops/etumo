"use client";

import { useEffect, useState, Suspense, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { db, auth } from "@/lib/firebase";
import { doc, getDoc, collection, addDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import LockedDocumentViewer, { type PreviewDocumentSettings, type PreviewTiptapNode } from "@/components/LockedDocumentViewer";
import GuidelineUploader from "@/components/GuidelineUploader";
import TermsConsentModal from "@/components/TermsConsentModal";
import OperationConfirmModal, { OperationQuote } from "@/components/OperationConfirmModal";
import SmsVerificationGate from "@/components/SmsVerificationGate";
import DocumentAnalysisPanel from "@/components/DocumentAnalysisPanel";
import PaymentModal from "@/components/PaymentModal";
import ProjectAiChat from "@/components/ProjectAiChat";
import { OPERATION_TARIFFS } from "@/lib/pricing";
import { PAYMENT_PRODUCTS, type PaymentProductId } from "@/lib/payment-products";
import { readApiBody, readApiResponse } from "@/lib/client-api";
import type { GuidelinesProfile } from "@/types";

const ResearchEditor = dynamic(() => import("@/components/ResearchEditor"), {
  ssr: false,
  loading: () => <div className="p-8 text-center text-sm text-gray-500">Preparing editor...</div>,
});

const FullDocumentEditor = dynamic(() => import("@/components/FullDocumentEditor"), {
  ssr: false,
  loading: () => <div className="fixed inset-0 z-[120] flex items-center justify-center bg-gray-100 text-sm text-gray-600">Opening Full Document Studio...</div>,
});

interface ChapterStructure {
  key: string;
  label: string;
  targetWordCount?: number | { min?: number; max?: number };
  targetWords?: number | { min?: number; max?: number };
}

interface ProjectData {
  topic: string;
  course: string;
  faculty: string;
  progress: number;
  guidelines?: {
    isCustomized: boolean;
    formattingRules: string;
    structure: ChapterStructure[];
  };
  guidelinesProfile?: GuidelinesProfile;
  content: {
    [key: string]: string;
  };
}

type PendingWorkspaceOperation = { type: "correction" };

const generationQuotes = [
  "Synthesizing academic literature...",
  "Structuring conceptual frameworks...",
  "Aligning with faculty guidelines...",
  "Formulating research objectives...",
  "Chaining memory from previous chapters...",
  "Applying critical analysis...",
  "Drafting final paragraphs..."
];

function WorkspaceContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const projectId = searchParams.get("id");

  const [project, setProject] = useState<ProjectData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [setupOption, setSetupOption] = useState<"guidelines" | "documents" | null>(null);

  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  const [previewChapter, setPreviewChapter] = useState<string | null>(null);
  const [isEditingSection, setIsEditingSection] = useState(false);
  const [isEditingFullDocument, setIsEditingFullDocument] = useState(false);
  const [analysisAppendText, setAnalysisAppendText] = useState<string | undefined>();
  const [previewSectionDocs, setPreviewSectionDocs] = useState<Record<string, PreviewTiptapNode | null>>({});
  const [previewDocumentSettings, setPreviewDocumentSettings] = useState<PreviewDocumentSettings | null>(null);
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);

  const [trafficErrorLevel, setTrafficErrorLevel] = useState<0 | 1 | 2>(0);
  const [failedChapterKey, setFailedChapterKey] = useState<string | null>(null);

  const [lockedPopup, setLockedPopup] = useState<boolean>(false);
  const [quoteIndex, setQuoteIndex] = useState(0);

  const [course, setCourse] = useState("");
  const [customTopic, setCustomTopic] = useState("");
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [showFeedbackPanel, setShowFeedbackPanel] = useState<boolean>(false);
  const [feedbackText, setFeedbackText] = useState<string>("");
  const [feedbackImage, setFeedbackImage] = useState<File | null>(null);
  const [applyingCorrection, setApplyingCorrection] = useState<boolean>(false);

  const [authCheckLoading, setAuthCheckLoading] = useState<boolean>(true); 
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [creditStatusLabel, setCreditStatusLabel] = useState<string>("Free Credits");
  const [creditBalanceLoading, setCreditBalanceLoading] = useState(true);
  const [creditBalanceError, setCreditBalanceError] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState<string | null>(null);
  const [phoneVerified, setPhoneVerified] = useState<boolean | null>(null);
  const [smsVerificationOpen, setSmsVerificationOpen] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState<boolean | null>(null);
  const [termsDialogOpen, setTermsDialogOpen] = useState(false);
  const [operationQuote, setOperationQuote] = useState<OperationQuote | null>(null);
  const [pendingOperation, setPendingOperation] = useState<PendingWorkspaceOperation | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [exportDialog, setExportDialog] = useState<{ chapterKey: string | null } | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [topUpDialogOpen, setTopUpDialogOpen] = useState(false);
  const [topUpProductId, setTopUpProductId] = useState<PaymentProductId | null>(null);
  const [insufficientCreditsPopup, setInsufficientCreditsPopup] = useState<{
    requiredCredits: number;
    availableCredits: number;
    sectionLabel?: string;
  } | null>(null);

  const refreshCreditBalance = useCallback(async (isActive: () => boolean = () => true) => {
    if (!auth.currentUser) {
      if (isActive()) {
        setCreditBalance(null);
        setPhoneVerified(null);
        setCreditBalanceLoading(false);
      }
      return;
    }

    if (isActive()) {
      setCreditBalanceLoading(true);
      setCreditBalanceError(null);
    }
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to refresh your credit balance.");
      const response = await fetch("/api/credits/balance", {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await readApiResponse<{
        creditBalance: number;
        phoneVerified?: boolean;
        currentPackageId?: string | null;
        purchasedCredits?: number;
        trialCredits?: number;
        promoCredits?: number;
      }>(
        response,
        "We couldn't load your credits. Please try again."
      );
      if (!Number.isSafeInteger(data.creditBalance) || data.creditBalance < 0) {
        throw new Error("Your credit balance couldn't be verified. Please try again.");
      }
      const pkg = (data.currentPackageId || "").toLowerCase();
      const nextStatusLabel =
        pkg.includes("research") ? "Research"
          : pkg.includes("plus") ? "Plus"
            : pkg.includes("standard") ? "Standard"
              : pkg.includes("starter") ? "Starter"
                : (data.purchasedCredits || 0) > 0 ? "Paid Credits"
                  : (data.trialCredits || 0) > 0 ? "Free Credits"
                    : (data.promoCredits || 0) > 0 ? "Promo Credits"
                      : "No Credits";
      if (isActive()) {
        setCreditBalance(data.creditBalance);
        setCreditStatusLabel(nextStatusLabel);
        setPhoneVerified(data.phoneVerified === true);
        setCreditBalanceError(null);
      }
    } catch (error) {
      if (isActive()) {
        setCreditBalanceError(error instanceof Error ? error.message : "We couldn't load your credits. Please try again.");
      }
    } finally {
      if (isActive()) setCreditBalanceLoading(false);
    }
  }, []);

  const handleCreditTopUpSuccess = useCallback(async () => {
    setTopUpProductId(null);
    await refreshCreditBalance();
  }, [refreshCreditBalance]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUserId(user?.uid || null);
      setAuthCheckLoading(false);

      if (!user) {
        const redirect = projectId ? `/workspace?id=${encodeURIComponent(projectId)}` : "/workspace";
        router.replace(`/login?redirect=${encodeURIComponent(redirect)}`);
      }
    });
    return () => unsubscribe();
  }, [projectId, router]);

  useEffect(() => {
    if (!currentUserId) {
      setCreditBalance(null);
      setPhoneVerified(null);
      setCreditBalanceLoading(false);
      return;
    }
    let active = true;
    void refreshCreditBalance(() => active);
    return () => {
      active = false;
    };
  }, [currentUserId, refreshCreditBalance]);

  useEffect(() => {
    let active = true;
    const fetchTermsConsent = async () => {
      if (!currentUserId || !auth.currentUser) {
        setAcceptedTerms(false);
        return;
      }
      try {
        const idToken = await auth.currentUser.getIdToken();
        const response = await fetch("/api/terms/consent", {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to check terms acceptance.");
        if (active) setAcceptedTerms(data.accepted === true);
      } catch {
        if (active) setAcceptedTerms(false);
      }
    };
    void fetchTermsConsent();
    return () => {
      active = false;
    };
  }, [currentUserId]);

  useEffect(() => {
    if (!projectId) {
      setLoading(false);
      return;
    }
    if (authCheckLoading) return;
    if (!currentUserId) {
      setLoading(false);
      return;
    }

    const fetchProject = async () => {
      setLoading(true);
      setAccessError(null);
      try {
        const docRef = doc(db, "projects", projectId);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const projectData = docSnap.data();
          if (projectData.userId !== currentUserId && projectData.ownerId !== currentUserId) {
            setAccessError("You do not have access to this project.");
            return;
          }
          setProject(projectData as ProjectData);
          setAccessError(null);
        } else {
          setAccessError("This project could not be found.");
        }
      } catch (err) {
        console.error("Failed to load project:", err);
        setAccessError("Failed to load this project. Please try again.");
      } finally {
        setLoading(false);
      }
    };

    fetchProject();
  }, [projectId, currentUserId, authCheckLoading]);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (generatingKey) {
      interval = setInterval(() => {
        setQuoteIndex((prev) => (prev + 1) % generationQuotes.length);
      }, 3000);
    }
    return () => clearInterval(interval);
  }, [generatingKey]);

  const handleGuidelinesComplete = async () => {
    if (!projectId) return;
    const docRef = doc(db, "projects", projectId);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) setProject(docSnap.data() as ProjectData);
    await refreshCreditBalance();
  };

  const handlePhoneVerificationSuccess = async () => {
    setSmsVerificationOpen(false);
    await refreshCreditBalance();
  };

  const handleInitiateProjectCreation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customTopic.trim()) return;
    if (!auth.currentUser) {
      router.push("/login?redirect=/workspace");
      return;
    }

    setSetupLoading(true);
    setSetupError(null);

    try {
      const createdAt = new Date().toISOString();
      const docRef = await addDoc(collection(db, "projects"), {
        topic: customTopic.trim(),
        course: course || "General",
        faculty: "General",
        progress: 10,
        content: {},
        userId: auth.currentUser.uid,
        createdAt,
        updatedAt: createdAt,
      });
      router.push(`/workspace?id=${docRef.id}`);
    } catch (err) {
      setSetupError("Failed to initialize your workspace database.");
      setSetupLoading(false);
    }
  };

  const profileStructure = project?.guidelinesProfile?.sections
    ?.slice()
    .sort((a, b) => a.order - b.order)
    .map((section) => ({
      key: section.id,
      label: section.title,
      targetWordCount: section.targetWordCount,
    }));
  const currentStructure = profileStructure?.length
    ? profileStructure
    : project?.guidelines?.isCustomized
      ? project.guidelines.structure
      : [];
  const workspaceStructure = currentStructure.filter((section) => section.key !== "guidelines");
  const currentExportCost = exportDialog?.chapterKey === null
    ? OPERATION_TARIFFS.cleanFullDocumentExport
    : OPERATION_TARIFFS.cleanSingleSectionExport;
  const isGuidelinesUploaded =
    project?.guidelinesProfile !== undefined || project?.guidelines?.isCustomized === true;
  const generatedChapters = Object.keys(project?.content || {});
  const requestPaidOperation = () => {
    if (acceptedTerms === true) return true;
    setTermsDialogOpen(true);
    return false;
  };

  const handleTermsAccepted = () => {
    setAcceptedTerms(true);
    setTermsDialogOpen(false);
  };

  const showTermsConsentIfRequired = (responseData: { code?: unknown }) => {
    if (responseData.code !== "TERMS_REQUIRED") return false;
    setAcceptedTerms(false);
    setTermsDialogOpen(true);
    return true;
  };

  const firstUngeneratedIndex = workspaceStructure.findIndex(
    (c) => c.key !== "guidelines" && !generatedChapters.includes(c.key)
  );

  const fullDocumentSections = currentStructure
    .filter((c) => c.key !== "guidelines" && project?.content[c.key])
    .map((c) => ({
      key: c.key,
      content: project?.content[c.key] || "",
      contentJson: previewSectionDocs[c.key] || null,
    }));

  const fullDocumentContent = fullDocumentSections
    .map((section) => section.content)
    .join("\n\n\n[PAGE BREAK]\n\n\n");

  useEffect(() => {
    if (!previewChapter || !projectId || !project || isEditingSection || isEditingFullDocument) return;
    const keysToLoad = previewChapter === "FULL_DOCUMENT"
      ? currentStructure
          .filter((c) => c.key !== "guidelines" && project.content[c.key])
          .map((c) => c.key)
      : [previewChapter];
    if (keysToLoad.length === 0) return;

    let active = true;
    (async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken || !active) return;
        const results = await Promise.allSettled(
          keysToLoad.map(async (key) => {
            const response = await fetch(
              `/api/sections?projectId=${encodeURIComponent(projectId)}&sectionKey=${encodeURIComponent(key)}`,
              { headers: { Authorization: `Bearer ${idToken}` } },
            );
            if (!response.ok) return null;
            const data = await readApiResponse<{
              contentJson?: PreviewTiptapNode | null;
              documentSettings?: PreviewDocumentSettings | null;
            }>(response, "Unable to load section preview.");
            return { key, data };
          }),
        );
        if (!active) return;
        const loadedDocs: Record<string, PreviewTiptapNode | null> = {};
        let loadedSettings: PreviewDocumentSettings | null = null;
        for (const result of results) {
          if (result.status === "fulfilled" && result.value) {
            const { key, data } = result.value;
            loadedDocs[key] = data?.contentJson || null;
            if (!loadedSettings && data?.documentSettings) {
              loadedSettings = data.documentSettings;
            }
          }
        }
        setPreviewSectionDocs((prev) => ({ ...prev, ...loadedDocs }));
        if (loadedSettings) setPreviewDocumentSettings(loadedSettings);
      } catch {
        // Fall back to plain-text preview silently if section fetch fails.
      }
    })();

    return () => {
      active = false;
    };
  }, [previewChapter, projectId, project, isEditingSection, isEditingFullDocument, currentStructure, previewRefreshKey]);

  const executeGenerateChapter = async (chapterKey: string) => {
    if (!requestPaidOperation()) return;
    if (!projectId) return;
    setGeneratingKey(chapterKey);
    setFailedChapterKey(null); 
    setQuoteIndex(0); 

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to continue.");
      const idempotencyKey = crypto.randomUUID();

      const res = await fetch("/api/chapters", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ projectId, chapterKey }),
      });

      const data = await readApiBody(res) || {};

      if (!res.ok) {
        if (showTermsConsentIfRequired(data)) return;
        if (res.status === 503 || data.code === "HIGH_TRAFFIC") {
          setFailedChapterKey(chapterKey);
          if (trafficErrorLevel === 0) {
            setTrafficErrorLevel(1);
            throw new Error("TRAFFIC_STRIKE_1");
          } else {
            setTrafficErrorLevel(2);
            throw new Error("TRAFFIC_STRIKE_2");
          }
        }
        if (res.status === 402) {
          const availableCredits = typeof data.availableCredits === "number" && Number.isFinite(data.availableCredits)
            ? data.availableCredits
            : (creditBalance ?? 0);
          const requiredCredits = typeof data.requiredCredits === "number" && Number.isFinite(data.requiredCredits)
            ? data.requiredCredits
            : 0;
          setCreditBalance(availableCredits);
          const matchedSection = workspaceStructure.find((item) => item.key === chapterKey);
          setInsufficientCreditsPopup({
            requiredCredits,
            availableCredits,
            sectionLabel: matchedSection?.label,
          });
          return;
        }
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `We couldn't draft this chapter. Please try again (HTTP ${res.status}).`
        );
      }

      if (typeof data.creditBalance === "number" &&
        Number.isSafeInteger(data.creditBalance) && data.creditBalance >= 0) {
        setCreditBalance(data.creditBalance);
      }
      if (Number.isSafeInteger(data.creditsCharged)) {
        setBillingNotice(`Charged ${data.creditsCharged} credits from Gemini token usage.`);
      }
      if (typeof data.chapterContent === "string" && data.chapterContent) {
        const cleanContent = data.chapterContent.replace(/\*/g, "");

        setProject((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            progress: Math.min(prev.progress + 5, 100),
            content: { ...prev.content, [chapterKey]: cleanContent },
          };
        });
        
        setTrafficErrorLevel(0);
        setFailedChapterKey(null);
        setPreviewChapter(chapterKey);
      }
    } catch (err: any) {
      if (err.message !== "TRAFFIC_STRIKE_1" && err.message !== "TRAFFIC_STRIKE_2") {
        alert("Error processing generation pipeline: " + err.message);
      }
    } finally {
      setGeneratingKey(null);
    }
  };

  const requestOperationQuote = async (
    input: { operation: "supervisor-revision"; chapterKey: string },
    pending: PendingWorkspaceOperation
  ) => {
    if (!requestPaidOperation() || !projectId) return;
    setLoadingQuote(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to continue.");
      const response = await fetch("/api/credits/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ ...input, projectId }),
      });
      const data = await readApiResponse<OperationQuote>(
        response,
        "We couldn't calculate the operation cost. Please try again."
      );
      setOperationQuote(data);
      setPendingOperation(pending);
    } catch (error) {
      alert(error instanceof Error ? error.message : "Unable to calculate the operation cost.");
    } finally {
      setLoadingQuote(false);
    }
  };

  const handleGenerateChapter = (chapterKey: string) => {
    void executeGenerateChapter(chapterKey);
  };

  // --- DOWNLOAD LOGIC ---
  const handleDownloadSingle = (chapterKey: string) => {
    if (!projectId) return;
    setExportDialog({ chapterKey });
  };

  const downloadExport = async (
    response: Response,
    filename: string
  ): Promise<void> => {
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      if (showTermsConsentIfRequired(errorData)) return;
      const message = response.status === 402
        ? `${errorData.error || "Insufficient credits."} Required: ${errorData.requiredCredits ?? "?"}; available: ${errorData.availableCredits ?? "?"}.`
        : errorData.error || "Export failed.";
      throw new Error(message);
    }

    const remainingCredits = Number(response.headers.get("X-Credit-Balance"));
    if (Number.isSafeInteger(remainingCredits) && remainingCredits >= 0) {
      setCreditBalance(remainingCredits);
    }
    try {
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (error) {
      throw new Error("The document was generated but could not be downloaded.");
    }
  };

  const executeSingleDownload = async (chapterKey: string, mode: "clean" | "watermarked") => {
    if (mode === "clean" && !requestPaidOperation()) return;
    setExportDialog(null);
    setIsExporting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to export this document.");

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      };
      if (mode === "clean") headers["Idempotency-Key"] = crypto.randomUUID();
      const response = await fetch("/api/compile-document", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId, chapterKey, isFullDocument: false, mode }),
      });
      const currentLabel = currentStructure.find((chapter) => chapter.key === chapterKey)?.label || chapterKey;
      await downloadExport(response, `${currentLabel.replace(/\s+/g, "_")}.docx`);
    } catch (error) {
      alert(error instanceof Error ? error.message : "Error downloading document.");
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadFullDocument = () => {
    if (!projectId) return;
    setExportDialog({ chapterKey: null });
  };

  const executeFullDownload = async (mode: "clean" | "watermarked") => {
    if (mode === "clean" && !requestPaidOperation()) return;
    setExportDialog(null);
    setIsExporting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to export this document.");

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      };
      if (mode === "clean") headers["Idempotency-Key"] = crypto.randomUUID();
      const response = await fetch("/api/compile-document", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId, chapterKey: "full", isFullDocument: true, mode }),
      });
      await downloadExport(
        response,
        `${project?.topic.substring(0, 30).replace(/\s+/g, "_")}_Complete_Research.docx`
      );
    } catch (error) {
      alert(error instanceof Error ? error.message : "Error compiling full document.");
    } finally {
      setIsExporting(false);
    }
  };

  // --- CORRECTIONS LOGIC ---
  const handleApplyCorrectionClick = () => {
    if (!previewChapter || !projectId || (!feedbackText.trim() && !feedbackImage)) return;
    void requestOperationQuote(
      { operation: "supervisor-revision", chapterKey: previewChapter },
      { type: "correction" }
    );
  };

  const executeCorrection = async (expectedCredits: number) => {
    if (!previewChapter || !projectId || (!feedbackText.trim() && !feedbackImage)) return;
    if (!requestPaidOperation()) return;
    setApplyingCorrection(true);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to apply corrections.");

      const formData = new FormData();
      formData.append("projectId", projectId);
      formData.append("chapterKey", previewChapter);
      formData.append("feedbackText", feedbackText);
      formData.append("expectedCredits", String(expectedCredits));
      if (feedbackImage) formData.append("image", feedbackImage);

      const res = await fetch("/api/corrections", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: formData,
      });

      const data = await readApiBody(res) || {};
      if (!res.ok && showTermsConsentIfRequired(data)) return;
      if (res.status === 402) {
        throw new Error(
          `${typeof data.error === "string" ? data.error : "Not enough credits."} Required: ${data.requiredCredits ?? "?"} credits. Available: ${data.availableCredits ?? "?"}.`
        );
      }
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `We couldn't apply these changes. Please try again (HTTP ${res.status}).`
        );
      }
      if (typeof data.creditBalance === "number" &&
        Number.isSafeInteger(data.creditBalance) && data.creditBalance >= 0) {
        setCreditBalance(data.creditBalance);
      }
      if (Number.isSafeInteger(data.creditsCharged)) {
        setBillingNotice(`Charged ${data.creditsCharged} credits from Gemini token usage.`);
      }

      if (typeof data.updatedContent === "string" && data.updatedContent) {
        const cleanContent = data.updatedContent.replace(/\*/g, "");

        setProject(prev => prev ? { 
          ...prev, 
          content: { ...prev.content, [previewChapter]: cleanContent } 
        } : null);

        setShowFeedbackPanel(false);
        setFeedbackText("");
        setFeedbackImage(null);
      } else {
        alert(data.error || "Failed to apply corrections.");
      }
    } catch (error) {
      alert(error instanceof Error ? error.message : "Error rewriting document.");
    } finally {
      setApplyingCorrection(false);
    }
  };

  const confirmPaidOperation = () => {
    const operation = pendingOperation;
    const expectedCredits = operationQuote?.requiredCredits;
    setOperationQuote(null);
    setPendingOperation(null);
    if (operation?.type === "correction" && expectedCredits !== undefined) {
      void executeCorrection(expectedCredits);
    }
  };

  const closePreview = () => {
    setPreviewChapter(null);
    setIsEditingSection(false);
    setAnalysisAppendText(undefined);
    setShowFeedbackPanel(false);
    setFeedbackText("");
    setFeedbackImage(null);
  };

  if (loading) {
    return (
      <div className="h-[80vh] flex flex-col items-center justify-center">
        <div className="relative flex items-center justify-center w-20 h-20">
          <div className="absolute w-full h-full border-4 border-gray-200 rounded-full"></div>
          <div className="absolute w-full h-full border-4 border-[#d97706] border-t-transparent rounded-full animate-spin"></div>
          <span className="font-extrabold text-[#d97706] text-2xl absolute">E</span>
        </div>
        <p className="mt-4 font-mono text-xs uppercase tracking-widest text-gray-500 animate-pulse">Initializing Workspace</p>
      </div>
    );
  }

  // --- PROJECT CREATION VIEW ---
  if (!projectId) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-8 py-8 mt-8 animate-in fade-in slide-in-from-bottom-4 duration-500 relative">
        <div className="mb-8">
          <Link href="/" className="text-sm font-bold text-gray-500 hover:text-black mb-4 inline-block transition-colors">&larr; Back to Home</Link>
          <h1 className="text-3xl font-bold tracking-tight text-gray-900">Get Started</h1>
          <p className="text-gray-500 mt-2">Enter your approved research topic below to initialize your free workspace.</p>
        </div>

        {setupError && <div className="mb-6 border-l-4 border-red-500 bg-red-50 p-4 text-red-700 text-sm font-bold shadow-sm rounded-r-lg">⚠️ {setupError}</div>}

        <form onSubmit={handleInitiateProjectCreation} className="bg-white p-6 sm:p-8 rounded-2xl shadow-xl border border-gray-100 flex flex-col gap-6">
          <div>
            <label className="block text-xs font-bold uppercase tracking-widest text-gray-500 mb-2">Approved Topic</label>
            <textarea
              placeholder="e.g., The Impact of Digital Procurement Systems on Local Government Performance..."
              rows={3}
              className="w-full bg-gray-50 border border-gray-200 p-4 rounded-xl outline-none focus:border-black focus:ring-1 focus:ring-black transition-all resize-none font-medium"
              value={customTopic}
              onChange={(e) => setCustomTopic(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-widest text-gray-500 mb-2">Course (Optional)</label>
            <input
              type="text"
              placeholder="e.g., Bachelor of Business Administration"
              className="w-full bg-gray-50 border border-gray-200 p-4 rounded-xl outline-none focus:border-black transition-all font-medium"
              value={course}
              onChange={(e) => setCourse(e.target.value)}
            />
          </div>
          <button 
            type="submit" 
            disabled={setupLoading || authCheckLoading || !customTopic.trim()} 
            className="mt-2 bg-black text-white font-bold py-4 rounded-xl hover:bg-gray-800 disabled:bg-gray-300 text-sm uppercase tracking-widest shadow-md flex justify-center items-center gap-2 transition-colors"
          >
            {setupLoading || authCheckLoading ? "Initializing..." : "Create Free Workspace \u2192"}
          </button>
        </form>
      </div>
    );
  }

  // --- ACTIVE WORKSPACE VIEW ---
  if (accessError) return <div className="p-8 text-sm text-center mt-10 text-red-700">{accessError}</div>;
  if (!project) return <div className="p-8 font-mono text-sm text-center mt-10">Project data corrupted. Please create a new project.</div>;

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 pb-24 relative">

      {exportDialog && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-options-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="export-options-title" className="text-xl font-black text-gray-900">
              Choose export format
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              {exportDialog.chapterKey === null ? "Complete document" : "Single section"} · Balance:{" "}
              {creditBalance === null ? "unavailable" : `${creditBalance} credits`}
            </p>
            {creditBalanceError && <p className="mt-2 text-xs text-red-600">{creditBalanceError}</p>}
            <p className="mt-3 text-xs leading-relaxed text-gray-500">
              Please review and verify all material and citations before submitting academic work.
            </p>
            <div className="mt-6 grid gap-3">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => exportDialog.chapterKey === null
                  ? executeFullDownload("watermarked")
                  : executeSingleDownload(exportDialog.chapterKey, "watermarked")}
                className="rounded-xl border border-gray-300 px-4 py-3 text-left hover:bg-gray-50 disabled:opacity-50"
              >
                <span className="block text-sm font-bold text-gray-900">Watermarked draft · Free</span>
                <span className="mt-1 block text-xs text-gray-500">A watermark is included in the exported document.</span>
              </button>
              <button
                type="button"
                disabled={isExporting || (creditBalance !== null && creditBalance < currentExportCost)}
                onClick={() => exportDialog.chapterKey === null
                  ? executeFullDownload("clean")
                  : executeSingleDownload(exportDialog.chapterKey, "clean")}
                className="rounded-xl bg-black px-4 py-3 text-left text-white hover:bg-gray-800 disabled:bg-gray-300"
              >
                <span className="block text-sm font-bold">
                  Clean export · {currentExportCost} credits
                </span>
                <span className="mt-1 block text-xs text-gray-300">Credits are charged only when the export succeeds.</span>
              </button>
              {creditBalance !== null && creditBalance < currentExportCost && (
                <p className="text-xs font-semibold text-amber-700">
                  Not enough credits for a clean export. Your saved work and free watermarked export remain available.
                </p>
              )}
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setExportDialog(null)}
                className="rounded-xl px-4 py-2 text-sm font-bold text-gray-500 hover:text-black disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {topUpDialogOpen && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="top-up-title">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="top-up-title" className="text-xl font-black text-gray-900">Choose a credit package</h2>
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
            <button type="button" onClick={() => setTopUpDialogOpen(false)} className="mt-5 w-full rounded-xl px-4 py-2 text-sm font-bold text-gray-500 hover:text-black">
              Cancel
            </button>
          </div>
        </div>
      )}
      {insufficientCreditsPopup && (
        <div
          className="fixed inset-0 z-[310] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in duration-200"
          role="dialog"
          aria-modal="true"
          aria-labelledby="insufficient-credits-title"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl border border-amber-100 animate-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-br from-amber-500 via-orange-500 to-amber-600 px-6 py-6 text-white">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-white/20 backdrop-blur-sm">
                <svg className="h-6 w-6 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </div>
              <h2 id="insufficient-credits-title" className="text-xl font-black tracking-tight">
                Top up to keep drafting
              </h2>
              <p className="mt-1 text-sm text-amber-50">
                {insufficientCreditsPopup.sectionLabel
                  ? `You're a few credits short to draft "${insufficientCreditsPopup.sectionLabel}".`
                  : "You're a few credits short to draft this section."}
              </p>
            </div>

            <div className="px-6 py-5">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4 text-center">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-gray-500">Your balance</span>
                  <span className="mt-1 block text-2xl font-black text-gray-900 tabular-nums">
                    {insufficientCreditsPopup.availableCredits.toLocaleString()}
                  </span>
                  <span className="text-xs font-medium text-gray-500">credits left</span>
                </div>
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-amber-700">Required</span>
                  <span className="mt-1 block text-2xl font-black text-amber-900 tabular-nums">
                    {insufficientCreditsPopup.requiredCredits.toLocaleString()}
                  </span>
                  <span className="text-xs font-medium text-amber-700">credits needed</span>
                </div>
              </div>

              {insufficientCreditsPopup.requiredCredits > insufficientCreditsPopup.availableCredits && (
                <p className="mt-3 text-center text-xs font-semibold text-amber-800">
                  Just {(insufficientCreditsPopup.requiredCredits - insufficientCreditsPopup.availableCredits).toLocaleString()} more credits needed — unused reserved credits are returned automatically.
                </p>
              )}

              <p className="mt-4 text-center text-xs leading-relaxed text-gray-600">
                Add a one-time Mobile Money credit pack in seconds with zero subscription. Your saved chapters stay safe and free to view and edit.
              </p>

              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                <button
                  type="button"
                  onClick={() => {
                    setInsufficientCreditsPopup(null);
                    setTopUpDialogOpen(true);
                  }}
                  className="flex-1 rounded-xl bg-[#d97706] px-5 py-3 text-sm font-black text-white shadow-md transition-colors hover:bg-[#b45309]"
                >
                  Purchase credits
                </button>
                <button
                  type="button"
                  onClick={() => setInsufficientCreditsPopup(null)}
                  className="rounded-xl border border-gray-300 bg-white px-5 py-3 text-sm font-bold text-gray-700 transition-colors hover:bg-gray-50"
                >
                  Okay
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {topUpProductId && (
        <PaymentModal
          productId={topUpProductId}
          description="One-time credit package purchase"
          onSuccess={handleCreditTopUpSuccess}
          onCancel={() => setTopUpProductId(null)}
        />
      )}

      <OperationConfirmModal
        quote={operationQuote}
        loading={loadingQuote}
        onConfirm={confirmPaidOperation}
        onCancel={() => {
          setOperationQuote(null);
          setPendingOperation(null);
        }}
      />

      <TermsConsentModal
        open={termsDialogOpen}
        onClose={() => setTermsDialogOpen(false)}
        onAccepted={handleTermsAccepted}
      />
      {smsVerificationOpen && (
        <SmsVerificationGate
          onCancel={() => setSmsVerificationOpen(false)}
          onSuccess={handlePhoneVerificationSuccess}
        />
      )}

      {lockedPopup && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 text-center animate-in zoom-in-95 duration-300 border border-gray-100">
            <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <h3 className="text-xl font-black text-gray-900 mb-2">Section Locked</h3>
            <p className="text-sm text-gray-600 mb-8 leading-relaxed">
              You must generate the previous sections sequentially to unlock this chapter. The Etomu Engine requires earlier context to maintain academic flow.
            </p>
            <button onClick={() => setLockedPopup(false)} className="w-full bg-black text-white font-bold py-3.5 rounded-xl uppercase tracking-widest text-xs hover:bg-gray-800 transition-colors shadow-md">
              I Understand
            </button>
          </div>
        </div>
      )}

      <div className="mb-10">
        <div className="flex items-center gap-2 mb-4">
          <span className="text-xs font-mono uppercase text-[#d97706] tracking-widest font-bold">
            {project.course || "Research"} Workspace
          </span>
          <span className="rounded-full bg-blue-50 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-blue-700">
            {creditBalance === null
              ? creditBalanceLoading ? "Loading credits..." : "Credits not loaded"
              : `${creditBalance} credits`}
          </span>
        </div>
        {billingNotice && (
          <p role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm font-semibold text-green-800">
            {billingNotice}
          </p>
        )}
        {creditBalanceError && (
          <p role="alert" className="mb-3 flex items-center gap-2 text-sm text-red-700">
              <span><strong>Credit balance unavailable.</strong> Saving, editing, previewing, and free exports still work.</span>
            <button
              type="button"
              onClick={() => void refreshCreditBalance()}
              disabled={creditBalanceLoading}
              className="font-bold underline disabled:opacity-50"
            >
              {creditBalanceLoading ? "Retrying..." : "Retry"}
            </button>
          </p>
        )}
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-gray-900 leading-snug text-left">
          {project.topic}
        </h1>
      </div>

      {creditBalance !== null && creditBalance <= 30 && (
        <div className="mb-8 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-bold text-amber-900">Your credit balance is low</h2>
            <p className="mt-1 text-sm text-amber-800">
              You have {creditBalance} credits. Saved work and free watermarked exports remain available.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTopUpDialogOpen(true)}
            className="shrink-0 rounded-xl bg-black px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-white hover:bg-gray-800"
          >
            Buy credits
          </button>
          <Link
            href="/pricing"
            className="shrink-0 rounded-xl border border-amber-300 bg-white px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-amber-900 hover:bg-amber-100"
          >
            View pricing
          </Link>
        </div>
      )}

      <div className="bg-blue-50 border border-blue-100 p-5 rounded-2xl mb-8 flex items-start gap-4">
        <div className="w-10 h-10 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center shrink-0 font-bold">i</div>
        <div>
          <h3 className="text-sm font-bold text-gray-900 uppercase tracking-widest mb-1">How this works</h3>
          <p className="text-sm text-gray-600 leading-relaxed">
            Follow the sections in order. Saved work and previews are always available. Watermarked exports are free; clean exports and AI operations use credits.
          </p>
        </div>

        {phoneVerified === false && (
          <div className="mb-8 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-bold text-amber-900">Get your one-time trial credits</h3>
              <p className="mt-1 text-sm text-amber-800">
                Verify a phone number to receive 150 trial credits, valid for 14 days.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSmsVerificationOpen(true)}
              className="shrink-0 rounded-xl bg-black px-4 py-3 text-xs font-bold uppercase tracking-wider text-white hover:bg-gray-800"
            >
              Verify phone
            </button>
          </div>
        )}
      </div>

      <div className="mb-8">
        <div className="flex justify-between items-end mb-2">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-widest">Project Completion</span>
          <span className="text-xl font-black text-gray-900">{project.progress}%</span>
        </div>
        <div className="w-full bg-gray-200 h-3 rounded-full overflow-hidden">
          <div className="bg-[#d97706] h-full transition-all duration-1000 ease-out" style={{ width: `${project.progress}%` }}></div>
        </div>
      </div>

      {!isGuidelinesUploaded ? (
        <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
          <div>
            <h2 className="text-xl font-black text-gray-900">Set up this research project</h2>
            <p className="mt-1 text-sm text-gray-600">
              Choose the setup that matches what you have. Guidelines create the chapter plan; research documents are optional.
            </p>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <button
              type="button"
              aria-pressed={setupOption === "guidelines"}
              onClick={() => setSetupOption(setupOption === "guidelines" ? null : "guidelines")}
              className={`rounded-xl border p-4 text-left transition-colors ${
                setupOption === "guidelines"
                  ? "border-amber-500 bg-amber-50 ring-1 ring-amber-500"
                  : "border-gray-200 hover:border-amber-400 hover:bg-amber-50/50"
              }`}
            >
              <span className="block text-xs font-bold uppercase tracking-wider text-amber-700">Option 1 · Recommended</span>
              <span className="mt-1 block font-bold text-gray-900">Add your university guidelines</span>
              <span className="mt-1 block text-sm text-gray-600">
                Upload your faculty manual so Etomu can build the right chapter plan and formatting.
              </span>
            </button>
            <button
              type="button"
              aria-pressed={setupOption === "documents"}
              onClick={() => setSetupOption(setupOption === "documents" ? null : "documents")}
              className={`rounded-xl border p-4 text-left transition-colors ${
                setupOption === "documents"
                  ? "border-blue-500 bg-blue-50 ring-1 ring-blue-500"
                  : "border-gray-200 hover:border-blue-400 hover:bg-blue-50/50"
              }`}
            >
              <span className="block text-xs font-bold uppercase tracking-wider text-blue-700">Option 2 · Optional</span>
              <span className="mt-1 block font-bold text-gray-900">Upload research documents</span>
              <span className="mt-1 block text-sm text-gray-600">
                Add source PDFs or text files to review and analyze for your project.
              </span>
            </button>
          </div>

          {setupOption === "guidelines" && (
            <div className="mt-5 border-t border-gray-100 pt-5">
              <GuidelineUploader
                projectId={projectId as string}
                onComplete={handleGuidelinesComplete}
                onBeforeUpload={requestPaidOperation}
                onTermsRequired={() => {
                  setAcceptedTerms(false);
                  setTermsDialogOpen(true);
                }}
              />
            </div>
          )}
          {setupOption === "documents" && (
            <div className="mt-5 border-t border-gray-100 pt-5">
              <DocumentAnalysisPanel
                projectId={projectId as string}
                sections={workspaceStructure
                  .filter((section) => Boolean(project.content[section.key]))
                  .map(({ key, label }) => ({ key, label }))}
                guidelinesAvailable={isGuidelinesUploaded}
                acceptedTerms={acceptedTerms}
                onTermsRequired={() => setTermsDialogOpen(true)}
                onBalanceChanged={setCreditBalance}
                onInsert={(sectionKey, text) => {
                  setAnalysisAppendText(text);
                  setPreviewChapter(sectionKey);
                  setIsEditingSection(true);
                }}
              />
            </div>
          )}
        </section>
      ) : (
        <div className="mb-6">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={setupOption === "documents"}
              onClick={() => setSetupOption(setupOption === "documents" ? null : "documents")}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                setupOption === "documents"
                  ? "border-blue-500 bg-blue-50 text-blue-800"
                  : "border-gray-200 bg-white text-gray-700 hover:border-blue-300 hover:bg-blue-50/50"
              }`}
            >
              {setupOption === "documents" ? "Hide research documents" : "Research documents"}
            </button>
            <button
              type="button"
              aria-pressed={setupOption === "guidelines"}
              onClick={() => setSetupOption(setupOption === "guidelines" ? null : "guidelines")}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                setupOption === "guidelines"
                  ? "border-amber-500 bg-amber-50 text-amber-800"
                  : "border-gray-200 bg-white text-gray-700 hover:border-amber-300 hover:bg-amber-50/50"
              }`}
            >
              {setupOption === "guidelines" ? "Hide guidelines" : "Update guidelines"}
            </button>
          </div>
          {setupOption === "guidelines" && (
            <div className="mt-3 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
              <GuidelineUploader
                projectId={projectId as string}
                onComplete={handleGuidelinesComplete}
                onBeforeUpload={requestPaidOperation}
                onTermsRequired={() => {
                  setAcceptedTerms(false);
                  setTermsDialogOpen(true);
                }}
              />
            </div>
          )}
          {setupOption === "documents" && (
            <div className="mt-3 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
              <DocumentAnalysisPanel
                projectId={projectId as string}
                sections={workspaceStructure
                  .filter((section) => Boolean(project.content[section.key]))
                  .map(({ key, label }) => ({ key, label }))}
                guidelinesAvailable={isGuidelinesUploaded}
                acceptedTerms={acceptedTerms}
                onTermsRequired={() => setTermsDialogOpen(true)}
                onBalanceChanged={setCreditBalance}
                onInsert={(sectionKey, text) => {
                  setAnalysisAppendText(text);
                  setPreviewChapter(sectionKey);
                  setIsEditingSection(true);
                }}
              />
            </div>
          )}
        </div>
      )}

      {!isGuidelinesUploaded && (
        <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          To create and generate your chapter plan, add your university guidelines using Option 1. You can upload and review research sources with Option 2 at any time.
        </p>
      )}

      <p className="mb-4 rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm text-blue-900">
        Drafting is billed by actual Gemini token usage, not by a required word-count target. A maximum credit amount is reserved before drafting, and unused credits are returned.
      </p>

      <div className="space-y-4">
        {workspaceStructure.map((chapter, index) => {
          const isGenerated = generatedChapters.includes(chapter.key);

          let isLocked = false;
          if (
            (!isGuidelinesUploaded && !isGenerated) ||
            (!isGenerated && firstUngeneratedIndex !== -1 && index > firstUngeneratedIndex)
          ) {
            isLocked = true;
          }

          const isNextUp = !isGenerated && !isLocked;

          let bgClass = 'bg-gray-50 border-gray-200 opacity-80';
          if (isGenerated) {
            bgClass = 'bg-green-50 border-green-200';
          } else if (isNextUp) {
            bgClass = 'bg-orange-50 border-orange-300 shadow-md ring-1 ring-orange-500/20';
          }

          const isCurrentlyGenerating = generatingKey === chapter.key;
          const sectionWordCount = (project.content[chapter.key] || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .length;
          
          return (
            <div key={chapter.key} className={`border rounded-2xl overflow-hidden transition-all duration-300 flex flex-col ${bgClass}`}>
              <div 
                className={`p-5 sm:p-6 flex flex-col sm:flex-row justify-between gap-4 ${isLocked ? 'cursor-not-allowed' : ''}`}
                onClick={() => { if (isLocked) setLockedPopup(true); }}
              >
                <div className="flex flex-col justify-center">
                  <div className="flex items-center gap-3 mb-1">
                    <h3 className={`font-bold sm:text-lg tracking-tight ${isLocked ? 'text-gray-500' : 'text-gray-900'}`}>
                      {chapter.label}
                    </h3>
                    {isGenerated && (
                      <span className="bg-green-200 text-green-800 text-[10px] font-black px-2 py-0.5 rounded uppercase tracking-widest">DONE</span>
                    )}
                    {isGenerated && (
                      <span className="bg-blue-100 text-blue-700 text-[10px] font-black px-2 py-0.5 rounded uppercase tracking-widest">Saved & Available</span>
                    )}
                    {isLocked && (
                      <svg className="w-4 h-4 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                      </svg>
                    )}
                  </div>
                  <p className="text-xs text-gray-500">
                    {isGenerated ? `${sectionWordCount.toLocaleString()} words saved` : "Ready to draft"}
                  </p>
                </div>

                <div className="shrink-0 flex items-center justify-start sm:justify-end mt-2 sm:mt-0">
                  {isGenerated ? (
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={(e) => { e.stopPropagation(); setPreviewChapter(chapter.key); }}
                        className="bg-white text-gray-800 hover:bg-gray-100 px-4 py-2.5 rounded-xl text-[10px] sm:text-xs font-bold uppercase tracking-widest transition-colors border border-gray-300 shadow-sm"
                      >
                        Preview (Free)
                      </button>
                      <button 
                        onClick={(e) => { e.stopPropagation(); handleDownloadSingle(chapter.key); }}
                        className="bg-[#d97706] hover:bg-[#b45309] text-white px-4 py-2.5 rounded-xl text-[10px] sm:text-xs font-bold uppercase tracking-widest transition-colors shadow-sm flex items-center gap-1"
                      >
                        Export options
                      </button>
                    </div>
                  ) : (
                    <button 
                      onClick={() => handleGenerateChapter(chapter.key)}
                      disabled={isLocked || generatingKey !== null || loadingQuote}
                      className={`px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-widest transition-colors border ${
                        isLocked 
                          ? 'bg-transparent text-gray-400 border-gray-300' 
                          : 'bg-[#d97706] text-white hover:bg-[#b45309] border-[#d97706] shadow-sm'
                      }`}
                    >
                      {isCurrentlyGenerating ? "Drafting..." : "Generate · token-based credits"}
                    </button>
                  )}
                </div>
              </div>

              {isCurrentlyGenerating && (
                <div className="bg-orange-100/50 border-t border-orange-200 px-6 py-3 flex items-center gap-3 animate-in fade-in duration-300">
                  <div className="w-4 h-4 border-2 border-[#d97706] border-t-transparent rounded-full animate-spin shrink-0" />
                  <span className="text-xs font-mono text-[#d97706] uppercase tracking-widest animate-pulse font-bold">
                    {generationQuotes[quoteIndex]}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-12 bg-white border border-gray-200 p-8 rounded-2xl text-center shadow-sm">
        <h3 className="text-xl font-black text-gray-900 mb-2">Complete Research Compilation</h3>
        <p className="text-gray-600 text-sm mb-6 max-w-lg mx-auto">
          Edit all your saved chapters in one full-document studio, preview the compilation, or export to Microsoft Word.
        </p>
        <div className="flex flex-col sm:flex-row justify-center gap-3">
          <button
            type="button"
            onClick={() => setIsEditingFullDocument(true)}
            disabled={generatedChapters.length === 0}
            className="bg-[#d97706] text-white font-extrabold px-8 py-4 rounded-xl uppercase tracking-widest hover:bg-[#b45309] transition-colors shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Edit Full Document (Free)
          </button>
          <button 
            onClick={() => setPreviewChapter("FULL_DOCUMENT")}
            disabled={generatedChapters.length === 0}
            className="bg-white text-gray-900 border-2 border-black font-extrabold px-8 py-4 rounded-xl uppercase tracking-widest hover:bg-gray-50 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Preview Document (Free)
          </button>
          <button 
            onClick={handleDownloadFullDocument}
            disabled={generatedChapters.length === 0}
            className="bg-black text-white font-extrabold px-8 py-4 rounded-xl uppercase tracking-widest hover:bg-gray-800 transition-colors shadow-lg hover:-translate-y-1 disabled:opacity-50 disabled:hover:-translate-y-0 disabled:cursor-not-allowed"
          >
            Export options
          </button>
        </div>
      </div>

      {isEditingFullDocument && generatedChapters.length > 0 && (
        <FullDocumentEditor
          projectId={projectId as string}
          projectTitle={project.topic}
          sections={workspaceStructure
            .filter((section) => Boolean(project.content[section.key]))
            .map((section) => ({
              key: section.key,
              label: section.label,
              text: project.content[section.key] || "",
            }))}
          creditBalance={creditBalance}
          onBalanceChanged={setCreditBalance}
          onTermsRequired={() => {
            setAcceptedTerms(false);
            setTermsDialogOpen(true);
          }}
          onPurchaseCredits={() => setTopUpDialogOpen(true)}
          onSectionSaved={(sectionKey, contentText) => {
            setProject((prev) =>
              prev
                ? {
                    ...prev,
                    content: { ...prev.content, [sectionKey]: contentText },
                  }
                : null
            );
            setPreviewRefreshKey((key) => key + 1);
          }}
          onExport={handleDownloadFullDocument}
          onClose={() => setIsEditingFullDocument(false)}
        />
      )}

      {project && projectId && (
        <ProjectAiChat
          projectId={projectId}
          projectTitle={project.topic}
          sectionLabels={Object.fromEntries(
            workspaceStructure.map((section) => [section.key, section.label])
          )}
          creditBalance={creditBalance}
          creditStatusLabel={creditStatusLabel}
          inEditor={isEditingFullDocument}
          onBalanceChanged={setCreditBalance}
          onTermsRequired={() => {
            setAcceptedTerms(false);
            setTermsDialogOpen(true);
          }}
          onPurchaseCredits={() => setTopUpDialogOpen(true)}
          onSectionUpdated={(sectionKey, contentText) => {
            setProject((prev) =>
              prev
                ? {
                    ...prev,
                    content: { ...prev.content, [sectionKey]: contentText },
                  }
                : null
            );
            setPreviewRefreshKey((key) => key + 1);
          }}
        />
      )}

      {/* --- ADD-ON TOOLS NAVIGATION --- */}
      <div className="mt-8 pt-8 border-t border-gray-200 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Link href="/originality" className="flex flex-col border border-yellow-300 bg-yellow-50 p-5 rounded-2xl hover:bg-yellow-100 transition-colors">
          <span className="text-sm font-bold text-yellow-900 uppercase tracking-widest mb-1">Originality Center</span>
          <span className="text-xs text-yellow-700 leading-relaxed">Review similarity reports and work through suggested text revisions.</span>
        </Link>
        <Link href="/data-collector" className="flex flex-col border border-orange-300 bg-orange-50 p-5 rounded-2xl hover:bg-orange-100 transition-colors">
          <span className="text-sm font-bold text-[#d97706] uppercase tracking-widest mb-1">Data Collector &rarr;</span>
          <span className="text-xs text-orange-700 leading-relaxed">Digitize research instruments and collect field responses.</span>
        </Link>
      </div>

      {previewChapter && (previewChapter === "FULL_DOCUMENT" ? fullDocumentContent : project.content[previewChapter]) && (
        <div className="fixed inset-0 z-[100] bg-white flex flex-col animate-in fade-in slide-in-from-bottom-4 duration-300">

          <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 bg-gray-50 shrink-0 shadow-sm z-10">
            <div className="flex items-center gap-3">
              {!isEditingSection && (
                <button
                  onClick={() => previewChapter === "FULL_DOCUMENT" ? handleDownloadFullDocument() : handleDownloadSingle(previewChapter)}
                  className="bg-[#d97706] text-white px-5 py-2.5 rounded-lg text-xs font-bold uppercase tracking-widest hover:bg-[#b45309] transition-colors shadow-sm"
                >
                  Export to DOCX &darr;
                </button>
              )}
              {previewChapter !== "FULL_DOCUMENT" && !isEditingSection && (
                <button
                  type="button"
                  onClick={() => setIsEditingSection(true)}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-gray-800 hover:bg-gray-100"
                >
                  Edit section · Free
                </button>
              )}
            </div>

            {!isEditingSection && (
              <button
                onClick={closePreview}
                className="text-xs font-bold text-gray-500 hover:text-red-600 uppercase tracking-widest transition-colors flex items-center gap-2 px-2 py-2"
              >
                Close Preview ✕
              </button>
            )}
          </div>

          {isEditingSection && previewChapter !== "FULL_DOCUMENT" ? (
            <ResearchEditor
              projectId={projectId as string}
              sectionKey={previewChapter}
              initialText={project.content[previewChapter] || ""}
              appendTextOnLoad={analysisAppendText}
              reviewSections={workspaceStructure
                .filter((section) => Boolean(project.content[section.key]))
                .map(({ key, label }) => ({ key, label }))}
              creditBalance={creditBalance}
              acceptedTerms={acceptedTerms}
              onBalanceChanged={setCreditBalance}
              onCancel={() => {
                setIsEditingSection(false);
                setAnalysisAppendText(undefined);
              }}
              onTermsRequired={() => {
                setAcceptedTerms(false);
                setTermsDialogOpen(true);
              }}
              onSaved={(contentText) => {
                setProject((previous) => previous
                  ? { ...previous, content: { ...previous.content, [previewChapter]: contentText } }
                  : previous);
                setPreviewRefreshKey((key) => key + 1);
              }}
            />
          ) : (
          <div className="flex-1 overflow-y-auto bg-gray-100">
            <div className="max-w-4xl mx-auto w-full min-h-full flex flex-col shadow-2xl my-8">

              <div className="flex-1 p-0">
                <LockedDocumentViewer
                  content={previewChapter === "FULL_DOCUMENT" ? fullDocumentContent : project.content[previewChapter]}
                  contentJson={previewChapter === "FULL_DOCUMENT" ? null : (previewSectionDocs[previewChapter] || null)}
                  sections={previewChapter === "FULL_DOCUMENT" ? fullDocumentSections : undefined}
                  documentSettings={previewDocumentSettings}
                />
              </div>

              {previewChapter !== "FULL_DOCUMENT" && (
                <div className="border-t border-gray-200 bg-white p-6 sm:p-10">
                  <div className="max-w-3xl mx-auto">
                    {!showFeedbackPanel ? (
                      <button
                        onClick={() => setShowFeedbackPanel(true)}
                        className="w-full bg-white text-gray-800 border border-gray-300 font-bold py-5 uppercase tracking-widest text-xs hover:bg-gray-50 transition-colors rounded-xl shadow-sm"
                      >
                        + Add Supervisor Corrections
                      </button>
                    ) : (
                      <div className="flex flex-col gap-4 animate-in slide-in-from-top-2 duration-200 bg-white border border-gray-200 p-6 rounded-2xl shadow-sm">
                        <div className="flex justify-between items-start">
                          <div>
                            <h4 className="font-bold text-sm text-gray-800 uppercase tracking-wider">Submit Supervisor Feedback</h4>
                            <p className="text-xs text-gray-500 mt-1">The AI will rewrite this chapter to reflect the feedback perfectly.</p>
                          </div>
                          <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold px-2 py-1 rounded uppercase tracking-widest">
                            10 Credits / Revision
                          </span>
                        </div>

                        <textarea
                          className="w-full border border-gray-200 p-4 bg-gray-50 outline-none text-sm rounded-xl focus:border-black resize-y min-h-[120px]"
                          placeholder="Type supervisor's comments here..."
                          value={feedbackText}
                          onChange={(e) => setFeedbackText(e.target.value)}
                        />

                        <div className="flex flex-col sm:flex-row gap-3 mt-2">
                          <label className="block text-xs font-bold uppercase tracking-widest text-gray-600">
                            Attach marked-up image (optional)
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              onChange={(event) => setFeedbackImage(event.target.files?.[0] || null)}
                              className="mt-2 block w-full text-sm font-normal normal-case tracking-normal"
                            />
                          </label>
                          {feedbackImage && (
                            <p className="text-xs text-gray-500">
                              Attached: {feedbackImage.name}
                              <button
                                type="button"
                                onClick={() => setFeedbackImage(null)}
                                className="ml-2 font-bold text-red-600"
                              >
                                Remove
                              </button>
                            </p>
                          )}

                          <button 
                            onClick={handleApplyCorrectionClick}
                            disabled={applyingCorrection || (!feedbackText.trim() && !feedbackImage)}
                            className="flex-1 bg-black hover:bg-gray-800 disabled:bg-gray-400 text-white px-4 py-3 text-xs font-bold uppercase tracking-widest transition-colors rounded-lg shadow-sm"
                          >
                            {applyingCorrection 
                              ? "Rewriting Chapter..." 
                              : "Apply Corrections · usage-based credits"}
                          </button>
                          <button onClick={() => setShowFeedbackPanel(false)} className="w-full sm:w-auto bg-red-50 text-red-600 border border-red-200 px-6 py-3 text-xs font-bold uppercase tracking-widest hover:bg-red-100 transition-colors rounded-lg shadow-sm">
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          )}
        </div>
      )}

    </div>
  );
}

export default function WorkspacePage() {
  return (
    <Suspense fallback={<div className="p-8 font-mono text-sm text-center mt-10 animate-pulse">Loading Workspace...</div>}>
      <WorkspaceContent />
    </Suspense>
  );
}
