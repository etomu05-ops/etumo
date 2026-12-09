"use client";

import Link from "next/link";
import { useState } from "react";
import { auth } from "@/lib/firebase";

interface TermsConsentModalProps {
  open: boolean;
  onClose: () => void;
  onAccepted: () => void;
}

export default function TermsConsentModal({
  open,
  onClose,
  onAccepted,
}: TermsConsentModalProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const acceptTerms = async () => {
    setLoading(true);
    setError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Please sign in again to accept the terms.");

      const response = await fetch("/api/terms/consent", {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to save your acceptance.");

      setConfirmed(false);
      onAccepted();
    } catch (acceptError) {
      setError(acceptError instanceof Error ? acceptError.message : "Unable to save your acceptance.");
    } finally {
      setLoading(false);
    }
  };

  const closeModal = () => {
    setConfirmed(false);
    setError(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-consent-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
        <h2 id="terms-consent-title" className="text-xl font-black text-gray-900">
          Review and accept the Terms of Service
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-gray-600">
          Credit-based AI operations and clean exports require your acceptance. Review generated material
          and citations, and follow your institution&apos;s academic integrity requirements.
        </p>
        <Link
          className="mt-3 inline-block text-sm font-bold text-blue-700 underline"
          href="/terms"
          target="_blank"
          rel="noreferrer"
        >
          Read the Terms of Service
        </Link>
        <label className="mt-5 flex items-start gap-3 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            disabled={loading}
            className="mt-1"
          />
          <span>I have read and agree to the Terms of Service.</span>
        </label>
        {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={closeModal}
            disabled={loading}
            className="rounded-lg px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={acceptTerms}
            disabled={!confirmed || loading}
            className="rounded-lg bg-black px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 disabled:bg-gray-300"
          >
            {loading ? "Saving..." : "Accept and continue"}
          </button>
        </div>
      </div>
    </div>
  );
}
