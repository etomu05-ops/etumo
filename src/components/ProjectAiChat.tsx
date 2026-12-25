"use client";

import { useEffect, useRef, useState } from "react";
import { auth } from "@/lib/firebase";
import { readApiBody } from "@/lib/client-api";
import { plainTextToEditorDocument } from "@/lib/editor-content";

export interface ProjectProposedChange {
  sectionKey: string;
  sectionLabel: string;
  summary: string;
  updatedText: string;
}

interface ProjectChatMessage {
  role: "user" | "assistant";
  content: string;
  followUpQuestions?: string[];
  proposedChanges?: ProjectProposedChange[];
  creditsCharged?: number;
}

interface ProjectAiChatProps {
  projectId: string;
  projectTitle: string;
  sectionLabels: Record<string, string>;
  creditBalance: number | null;
  creditStatusLabel?: string;
  inEditor?: boolean;
  onBalanceChanged: (newBalance: number) => void;
  onTermsRequired: () => void;
  onPurchaseCredits: () => void;
  onSectionUpdated: (sectionKey: string, contentText: string) => void;
}

const STARTER_PROMPTS = [
  "Can we switch to quantitative research instead of qualitative?",
  "Review my research objectives and methodology alignment",
  "What weak points might a supervisor flag in this draft?",
  "Suggest follow-up questions to strengthen my literature review",
];

export default function ProjectAiChat({
  projectId,
  projectTitle,
  sectionLabels,
  creditBalance,
  creditStatusLabel = "Credits",
  inEditor = false,
  onBalanceChanged,
  onTermsRequired,
  onPurchaseCredits,
  onSectionUpdated,
}: ProjectAiChatProps) {
  const [open, setOpen] = useState(false);
  const [labelHidden, setLabelHidden] = useState(false);
  const [messages, setMessages] = useState<ProjectChatMessage[]>([
    {
      role: "assistant",
      content: `I'm your Etomu Research Director for "${projectTitle || "this project"}". Ask me anything about your research, explore trade-offs (like quantitative vs qualitative), or tell me what to change in your document. Replies use your credits based on actual tokens used.`,
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [appliedKeys, setAppliedKeys] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [insufficient, setInsufficient] = useState<{ required: number; available: number } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, open]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || loading) return;

    const historyToSend = [...messages, { role: "user" as const, content: text }];
    setMessages(historyToSend);
    setInput("");
    setError(null);
    setInsufficient(null);
    setLoading(true);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error("Please sign in again to chat with your Project AI.");
      }

      const response = await fetch("/api/chat/project", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          sectionLabels,
          messages: historyToSend.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = (await readApiBody(response)) || {};

      if (data.code === "TERMS_REQUIRED") {
        onTermsRequired();
        setMessages((prev) => prev.slice(0, -1));
        return;
      }
      if (response.status === 402) {
        setInsufficient({
          required: typeof data.requiredCredits === "number" ? data.requiredCredits : 1,
          available: typeof data.availableCredits === "number" ? data.availableCredits : (creditBalance ?? 0),
        });
        setMessages((prev) => prev.slice(0, -1));
        return;
      }
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `Unable to reach Project AI (HTTP ${response.status}).`
        );
      }

      if (typeof data.creditBalance === "number") {
        onBalanceChanged(data.creditBalance);
      }

      const replyText = typeof data.reply === "string" ? data.reply : "Done.";
      const followUpQuestions = Array.isArray(data.followUpQuestions)
        ? data.followUpQuestions.filter((q): q is string => typeof q === "string")
        : [];
      const proposedChanges = Array.isArray(data.proposedChanges)
        ? (data.proposedChanges as ProjectProposedChange[])
        : [];

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: replyText,
          followUpQuestions,
          proposedChanges,
          creditsCharged: typeof data.creditsCharged === "number" ? data.creditsCharged : undefined,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const applyChange = async (change: ProjectProposedChange, changeId: string) => {
    if (applyingKey) return;
    setApplyingKey(changeId);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again before applying changes.");
      const contentJson = plainTextToEditorDocument(change.updatedText);
      const response = await fetch("/api/sections", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          sectionKey: change.sectionKey,
          contentJson,
        }),
      });
      const data = (await readApiBody(response)) || {};
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Unable to save this proposed change."
        );
      }
      const savedText = typeof data.contentText === "string" ? data.contentText : change.updatedText;
      onSectionUpdated(change.sectionKey, savedText);
      setAppliedKeys((prev) => ({ ...prev, [changeId]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply change.");
    } finally {
      setApplyingKey(null);
    }
  };

  return (
    <div className={`fixed right-5 flex flex-col items-end gap-3 ${inEditor ? "bottom-12 z-[130]" : "bottom-5 z-[115]"}`}>
      {open && (
        <div
          role="dialog"
          aria-label="Project Research AI Assistant"
          className="flex h-[560px] max-h-[82vh] w-[400px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl"
        >
          {/* Header */}
          <div className="flex items-center justify-between bg-black px-4 py-3 text-white">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#d97706]">
                <svg className="h-4 w-4 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l1.9 4.8L19 9.7l-4.2 3.1 1.4 5.2L12 15.1 7.8 18l1.4-5.2L5 9.7l5.1-1.9L12 3Z" />
                </svg>
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-black tracking-wide">Etomu AI</p>
                <p className="truncate text-[10px] text-gray-300">
                  {creditStatusLabel} · {creditBalance !== null ? `${creditBalance.toLocaleString()} credits left` : "Credit-billed"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onPurchaseCredits}
                title="Purchase more credits for AI edits and chat."
                className="rounded-md bg-[#d97706] px-2 py-1 text-[10px] font-bold text-white hover:bg-[#b45309]"
              >
                + Credits
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="Close Project AI chat"
                className="rounded px-1.5 py-0.5 text-sm font-bold text-gray-300 hover:bg-white/10 hover:text-white"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto bg-gray-50 p-3 text-xs">
            {messages.map((msg, msgIdx) => (
              <div key={msgIdx} className="space-y-2">
                <div className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[90%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                      msg.role === "user"
                        ? "rounded-br-sm bg-black text-white"
                        : "rounded-bl-sm border border-gray-200 bg-white text-gray-800 shadow-sm"
                    }`}
                  >
                    {msg.content}
                    {typeof msg.creditsCharged === "number" && (
                      <p className="mt-1.5 border-t border-gray-100 pt-1 text-[10px] font-semibold text-gray-400">
                        Used {msg.creditsCharged} {msg.creditsCharged === 1 ? "credit" : "credits"}
                      </p>
                    )}
                  </div>
                </div>

                {/* Proposed Document Changes */}
                {msg.proposedChanges && msg.proposedChanges.length > 0 && (
                  <div className="space-y-2 pl-1">
                    {msg.proposedChanges.map((change, cIdx) => {
                      const changeId = `${msgIdx}-${cIdx}-${change.sectionKey}`;
                      const isApplied = Boolean(appliedKeys[changeId]);
                      const isApplying = applyingKey === changeId;
                      return (
                        <div
                          key={changeId}
                          className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 shadow-sm"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[10px] font-black uppercase tracking-wider text-[#b45309]">
                                Proposed Edit · {change.sectionLabel}
                              </p>
                              <p className="mt-0.5 text-[11px] font-semibold text-gray-800">
                                {change.summary}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={isApplied || Boolean(applyingKey)}
                              onClick={() => void applyChange(change, changeId)}
                              className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                                isApplied
                                  ? "bg-green-600 text-white"
                                  : "bg-black text-white hover:bg-gray-800 disabled:bg-gray-400"
                              }`}
                            >
                              {isApplied ? "Applied ✓" : isApplying ? "Saving..." : "Apply change"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Follow-up Question Chips */}
                {msg.followUpQuestions && msg.followUpQuestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pl-1">
                    {msg.followUpQuestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        disabled={loading}
                        onClick={() => void sendMessage(q)}
                        className="rounded-full border border-gray-300 bg-white px-2.5 py-1 text-left text-[11px] font-semibold text-gray-700 hover:border-[#d97706] hover:bg-amber-50"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {messages.length === 1 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {STARTER_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendMessage(q)}
                    className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-left text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-sm border border-gray-200 bg-white px-3.5 py-2 text-gray-500 shadow-sm">
                  Analyzing your project...
                </div>
              </div>
            )}

            {insufficient && (
              <div className="rounded-xl border border-amber-300 bg-amber-100 p-3 text-[11px] text-amber-950">
                <p className="font-bold">Not enough credits to continue</p>
                <p className="mt-1">
                  Available: <strong>{insufficient.available}</strong> · Required: at least <strong>{insufficient.required}</strong>
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setInsufficient(null);
                      onPurchaseCredits();
                    }}
                    className="rounded-md bg-[#d97706] px-2.5 py-1 font-bold text-white hover:bg-[#b45309]"
                  >
                    Purchase credits
                  </button>
                  <button
                    type="button"
                    onClick={() => setInsufficient(null)}
                    className="rounded-md border border-amber-400 bg-white px-2.5 py-1 font-bold text-amber-900"
                  >
                    Okay
                  </button>
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
                {error}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
            className="flex items-center gap-2 border-t border-gray-200 bg-white p-2.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about your project or request changes..."
              maxLength={3000}
              className="flex-1 rounded-full border border-gray-300 px-3.5 py-2 text-xs focus:border-black focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || loading}
              title="Send message (billed by AI tokens used)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#d97706] text-white hover:bg-[#b45309] disabled:bg-gray-300"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </button>
          </form>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          title={inEditor && labelHidden ? "Open Etomu AI" : "Etomu AI — Ask anything about this project, explore ideas, or request edits directly (uses credits)."}
          aria-label="Open Etomu AI"
          className={`flex items-center gap-2 rounded-full bg-black text-xs font-black text-white shadow-xl ring-2 ring-[#d97706] transition-transform hover:scale-105 hover:bg-gray-900 ${
            inEditor && labelHidden ? "h-11 w-11 justify-center p-0" : "px-4 py-3"
          }`}
        >
          <svg className="h-5 w-5 shrink-0 text-[#f59e0b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l1.9 4.8L19 9.7l-4.2 3.1 1.4 5.2L12 15.1 7.8 18l1.4-5.2L5 9.7l5.1-1.9L12 3Z" />
          </svg>
          {!(inEditor && labelHidden) && (
            <span>{open ? "Close AI" : "Etomu AI"}</span>
          )}
        </button>
        {inEditor && !open && !labelHidden && (
          <button
            type="button"
            onClick={() => setLabelHidden(true)}
            title="Hide Etomu AI label"
            aria-label="Hide Etomu AI label"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-gray-300 bg-white text-xs font-bold text-gray-600 shadow-md hover:bg-gray-100 hover:text-black"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
