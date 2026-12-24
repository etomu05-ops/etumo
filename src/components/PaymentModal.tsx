"use client";

import { useState, useEffect, useRef } from "react";
import { auth } from "@/lib/firebase";
import { PAYMENT_PRODUCTS, PaymentProductId } from "@/lib/payment-products";

interface PaymentModalProps {
  productId: PaymentProductId;
  description: string;
  onSuccess: () => void;
  onCancel: () => void;
}

export default function PaymentModal({ productId, description, onSuccess, onCancel }: PaymentModalProps) {
  const [phoneNumber, setPhoneNumber] = useState("");
  const [step, setStep] = useState<"input" | "processing" | "waiting_for_pin" | "success" | "failed">("input");
  const [errorMessage, setErrorMessage] = useState("");
  const [reference, setReference] = useState<string | null>(null);
  const product = PAYMENT_PRODUCTS[productId];
  const onSuccessRef = useRef(onSuccess);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    let successTimeout: ReturnType<typeof setTimeout> | undefined;

    if (step === "waiting_for_pin" && reference) {
      interval = setInterval(async () => {
        try {
          const currentUser = auth.currentUser;
          if (!currentUser) throw new Error("Please sign in again to check your payment.");
          const idToken = await currentUser.getIdToken();
          const response = await fetch(`/api/pay/status?reference=${encodeURIComponent(reference)}`, {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Unable to check the payment status.");

          if (data.status === "Success") {
            setStep("success");
            if (interval) clearInterval(interval);
            successTimeout = setTimeout(() => onSuccessRef.current(), 1500);
          } else if (data.status === "Failed") {
            setStep("failed");
            setErrorMessage("The payment failed or was cancelled.");
            if (interval) clearInterval(interval);
          }
        } catch (error) {
          console.error("MarzPay status polling failed:", error);
        }
      }, 8_000);
    }

    return () => {
      if (interval) clearInterval(interval);
      if (successTimeout) clearTimeout(successTimeout);
    };
  }, [step, reference]);

  const handleInitiatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep("processing");
    setErrorMessage("");

    try {
      const currentUser = auth.currentUser;
      if (!currentUser) throw new Error("Please sign in again to continue.");
      const idToken = await currentUser.getIdToken();
      const response = await fetch("/api/pay/initiate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ productId, phoneNumber }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to initiate payment.");

      setReference(data.reference);
      setStep("waiting_for_pin");
    } catch (error) {
      setStep("input");
      setErrorMessage(error instanceof Error ? error.message : "Unable to initiate payment.");
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-gray-900/90 p-4 backdrop-blur-sm animate-in fade-in duration-300">
      <div className="relative w-full max-w-md border-t-4 border-[#d97706] bg-white p-8 shadow-2xl">
        {step !== "waiting_for_pin" && step !== "success" && (
          <button onClick={onCancel} className="absolute right-4 top-4 p-2 text-xl font-bold text-gray-400 transition-colors hover:text-black">✕</button>
        )}

        {step === "input" && (
          <div className="animate-in slide-in-from-bottom-4 duration-300">
            <h2 className="mb-2 text-2xl font-black tracking-tight text-gray-900">Etomu Pay checkout</h2>
            <p className="mb-6 text-sm font-medium text-gray-500">{description}</p>
            <div className="mb-6 flex items-center justify-between border border-orange-200 bg-orange-50 p-4">
              <span className="text-xs font-bold uppercase tracking-widest text-orange-900">Total due</span>
              <span className="text-xl font-black text-[#d97706]">{product.amountUgx.toLocaleString()} UGX</span>
            </div>
            {product.kind === "credits" && (
              <p className="mb-4 text-sm font-semibold text-gray-700">
                You will receive {product.credits.toLocaleString()} credits after Etomu Pay confirms payment.
              </p>
            )}
            {errorMessage && <p className="mb-4 border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-600">{errorMessage}</p>}
            <form onSubmit={handleInitiatePayment}>
              <label className="mb-2 block text-xs font-bold uppercase tracking-widest text-gray-900">Ugandan Mobile Money Number</label>
              <input
                type="tel"
                placeholder="077XXXXXXX or +2567XXXXXXX"
                className="mb-6 w-full border-2 border-gray-300 p-4 font-mono text-lg outline-none transition-colors focus:border-black"
                value={phoneNumber}
                onChange={(event) => setPhoneNumber(event.target.value)}
                required
              />
              <button type="submit" className="w-full bg-black py-4 text-xs font-bold uppercase tracking-widest text-white shadow-md transition-colors hover:bg-gray-800">
                Pay with MTN or Airtel Money
              </button>
            </form>
          </div>
        )}

        {step === "processing" && (
          <div className="animate-in zoom-in-95 py-8 text-center duration-300">
            <div className="mx-auto mb-6 h-12 w-12 animate-spin rounded-full border-4 border-gray-200 border-t-[#d97706]" />
            <h3 className="mb-2 text-lg font-bold text-gray-900">Connecting to Etomu Pay...</h3>
            <p className="text-xs uppercase tracking-widest text-gray-500">Creating a secure collection</p>
          </div>
        )}

        {step === "waiting_for_pin" && (
          <div className="animate-in slide-in-from-bottom-4 py-8 text-center duration-300">
            <div className="mx-auto mb-6 flex h-20 w-20 animate-pulse items-center justify-center rounded-full bg-orange-100">
              <svg className="h-10 w-10 text-[#d97706]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
            </div>
            <h3 className="mb-2 text-xl font-black tracking-tight text-gray-900">Check your phone</h3>
            <p className="mb-8 text-sm font-medium leading-relaxed text-gray-600">
              Approve the Etomu Pay prompt sent to <b className="text-black">{phoneNumber}</b>.
            </p>
            <div className="flex items-center justify-center gap-3 text-xs font-bold uppercase tracking-widest text-[#d97706]">
              <div className="h-3 w-3 animate-spin rounded-full border-2 border-[#d97706] border-t-transparent" />
              Waiting for provider confirmation...
            </div>
          </div>
        )}

        {step === "success" && (
          <div className="animate-in zoom-in-95 py-8 text-center duration-300">
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-green-100">
              <span className="text-4xl">✓</span>
            </div>
            <h3 className="mb-2 text-xl font-black uppercase tracking-widest text-green-700">Payment confirmed</h3>
            <p className="text-sm font-medium text-gray-600">
              {product.kind === "credits" ? `${product.credits.toLocaleString()} credits were added to your account.` : "Your payment was confirmed."}
            </p>
          </div>
        )}

        {step === "failed" && (
          <div className="animate-in slide-in-from-bottom-4 py-8 text-center duration-300">
            <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-red-100">
              <span className="text-3xl text-red-600">✕</span>
            </div>
            <h3 className="mb-2 text-xl font-black text-gray-900">Payment not completed</h3>
            <p className="mb-8 text-sm font-medium text-gray-600">{errorMessage}</p>
            <button onClick={() => { setReference(null); setStep("input"); }} className="w-full bg-black py-4 text-xs font-bold uppercase tracking-widest text-white shadow-md transition-colors hover:bg-gray-800">
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
