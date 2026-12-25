"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { readApiResponse } from "@/lib/client-api";

interface HelpMessage {
  role: "user" | "assistant";
  content: string;
}

const QUICK_QUESTIONS = [
  "How much do credits cost?",
  "How do I export a clean Word document?",
  "Are watermarked drafts free?",
  "How does Etomu Pay work?",
];

export default function EtomuHelpWidget() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<HelpMessage[]>([
    {
      role: "assistant",
      content:
        "Hi! I'm the Etomu assistant. Ask me anything about pricing, credits, Etomu Pay, exporting Word documents, university guidelines, or how to use the workspace.",
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, open]);

  // Hide inside /workspace so it doesn't overlap the Project Research AI button.
  if (pathname?.startsWith("/workspace")) {
    return null;
  }

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || loading) return;
    const nextMessages: HelpMessage[] = [...messages, { role: "user", content: text }];
    setMessages(nextMessages);
    setInput("");
    setError(null);
    setLoading(true);
    try {
      const response = await fetch("/api/chat/etomu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: nextMessages }),
      });
      const data = await readApiResponse<{ reply?: string }>(
        response,
        "Unable to get an answer right now. Please try again."
      );
      if (!data.reply) throw new Error("No reply returned.");
      setMessages((prev) => [...prev, { role: "assistant", content: data.reply! }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed bottom-5 right-5 z-[180] flex flex-col items-end gap-3">
      {open && (
        <div
          role="dialog"
          aria-label="Etomu Help Assistant"
          className="flex h-[460px] max-h-[75vh] w-[340px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl"
        >
          <div className="flex items-center justify-between bg-black px-4 py-3 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#d97706]">
                <svg className="h-4 w-4 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5m-9 6 2.5-3H19a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z" />
                </svg>
              </div>
              <div>
                <p className="text-xs font-black tracking-wide">Ask Etomu</p>
                <p className="text-[10px] text-gray-300">Free help about Etomu & pricing</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="Close help chat"
              className="rounded px-1.5 py-0.5 text-sm font-bold text-gray-300 hover:bg-white/10 hover:text-white"
            >
              ✕
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto bg-gray-50 p-3 text-xs">
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                    msg.role === "user"
                      ? "rounded-br-sm bg-black text-white"
                      : "rounded-bl-sm border border-gray-200 bg-white text-gray-800 shadow-sm"
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}

            {messages.length === 1 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {QUICK_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendMessage(q)}
                    className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-sm border border-gray-200 bg-white px-3.5 py-2 text-gray-500 shadow-sm">
                  Thinking...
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
              placeholder="Ask anything about Etomu..."
              maxLength={1500}
              className="flex-1 rounded-full border border-gray-300 px-3.5 py-2 text-xs focus:border-black focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || loading}
              title="Send message"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#d97706] text-white hover:bg-[#b45309] disabled:bg-gray-300"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title="Ask Etomu — Get instant answers about Etomu Research, credits, Etomu Pay, and exports."
        aria-label="Ask Etomu help assistant"
        className="group flex h-14 w-14 items-center justify-center rounded-full bg-black text-white shadow-xl ring-2 ring-[#d97706]/80 transition-transform hover:scale-105 hover:bg-gray-900"
      >
        {open ? (
          <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        ) : (
          <svg className="h-7 w-7 text-[#f59e0b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5m-9 6 2.5-3H19a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z" />
          </svg>
        )}
      </button>
    </div>
  );
}
