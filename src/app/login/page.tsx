"use client";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import AuthModal from "@/components/AuthModal";

function LoginContent() {
  const router = useRouter();

  return (
    <main className="flex min-h-[60vh] flex-1 items-center justify-center">
      <AuthModal
        isOpen
        onClose={() => router.push("/")}
        onSuccess={() => router.push("/dashboard")}
        initializing={false}
      />
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="flex min-h-[60vh] flex-1 items-center justify-center">Loading sign-in…</div>}>
      <LoginContent />
    </Suspense>
  );
}
