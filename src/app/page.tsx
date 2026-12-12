"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { onAuthStateChanged, User } from "firebase/auth";
import { collection, getDocs, query, Timestamp, where } from "firebase/firestore";
import AuthModal from "@/components/AuthModal";
import { auth, db } from "@/lib/firebase";

interface ResearchProject {
  id: string;
  topic: string;
  course: string;
  progress: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function timestampToMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function projectActivityTime(project: ResearchProject): number {
  return Math.max(timestampToMillis(project.updatedAt), timestampToMillis(project.createdAt));
}

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [resumeProject, setResumeProject] = useState<ResearchProject | null>(null);
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [pendingRoute, setPendingRoute] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let requestId = 0;

    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      const currentRequestId = ++requestId;
      if (!active) return;

      setUser(currentUser);
      setAuthReady(true);
      setProjectLoadError(null);

      if (!currentUser) {
        setResumeProject(null);
        setProjectLoading(false);
        return;
      }

      setProjectLoading(true);
      try {
        const [ownedProjects, legacyProjects] = await Promise.all([
          getDocs(query(collection(db, "projects"), where("userId", "==", currentUser.uid))),
          getDocs(query(collection(db, "projects"), where("ownerId", "==", currentUser.uid))),
        ]);
        if (!active || currentRequestId !== requestId) return;

        const projectsById = new Map<string, ResearchProject>();
        for (const snapshot of [...ownedProjects.docs, ...legacyProjects.docs]) {
          const data = snapshot.data();
          projectsById.set(snapshot.id, {
            id: snapshot.id,
            topic: typeof data.topic === "string" && data.topic.trim()
              ? data.topic.trim()
              : "Untitled research project",
            course: typeof data.course === "string" ? data.course : "",
            progress: typeof data.progress === "number" && Number.isFinite(data.progress)
              ? Math.max(0, Math.min(100, data.progress))
              : 0,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          });
        }

        const mostRecentProject = Array.from(projectsById.values())
          .sort((left, right) => projectActivityTime(right) - projectActivityTime(left))[0] || null;
        setResumeProject(mostRecentProject);
      } catch (error) {
        console.error("Failed to load the user's recent research project:", error);
        if (active && currentRequestId === requestId) {
          setProjectLoadError("We couldn't load your recent project. You can still find it in My Projects.");
        }
      } finally {
        if (active && currentRequestId === requestId) setProjectLoading(false);
      }
    });

    return () => {
      active = false;
      requestId += 1;
      unsubscribe();
    };
  }, []);

  const handleActionClick = (route: string) => {
    if (user) {
      router.push(route);
    } else {
      setPendingRoute(route);
      setShowAuthModal(true);
    }
  };

  const handleAuthSuccess = () => {
    setShowAuthModal(false);
    router.push(pendingRoute || "/workspace");
  };

  return (
    <div className="relative min-h-screen w-full bg-white font-sans">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-8 sm:px-8 md:py-12">
        <section className="relative overflow-hidden !rounded-3xl border border-slate-200 bg-gradient-to-br from-slate-50 via-white to-blue-50 px-6 py-10 shadow-sm sm:px-10 md:px-14 md:py-14">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-50"
            style={{
              backgroundImage: "linear-gradient(rgba(71, 85, 105, 0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(71, 85, 105, 0.08) 1px, transparent 1px)",
              backgroundSize: "40px 40px",
              maskImage: "linear-gradient(115deg, black, transparent 82%)",
            }}
          />
          <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-blue-100/70 blur-3xl" />
          <div className="relative max-w-3xl">
            <p className="mb-5 inline-flex !rounded-full border border-blue-100 bg-white/80 px-3 py-1 text-xs font-bold uppercase tracking-[0.16em] text-blue-700">
              Research support, made simple
            </p>
            <h1 className="mb-5 max-w-2xl text-4xl font-black leading-tight tracking-tight text-slate-950 sm:text-5xl md:text-6xl">
              Go from research topic to finished document.
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
              Add your university guidelines, build your research one section at a time, then edit and export your work.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => handleActionClick(resumeProject
                  ? `/workspace?id=${encodeURIComponent(resumeProject.id)}`
                  : "/workspace")}
                disabled={!authReady}
                className="inline-flex min-h-12 items-center justify-center !rounded-xl bg-slate-950 px-6 py-3 text-sm font-bold text-white transition-all hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
              >
                {authReady ? resumeProject ? "Continue your project" : "Start your research" : "Loading..."}
                <span aria-hidden="true" className="ml-2">→</span>
              </button>
              <Link
                href="/how-to"
                className="inline-flex min-h-12 items-center justify-center !rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-bold text-slate-800 transition-colors hover:border-slate-500 hover:bg-slate-50"
              >
                How it works <span aria-hidden="true" className="ml-2">→</span>
              </Link>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium text-slate-600">
              <span>✓ Follow your university guide</span>
              <span>✓ Edit your own work</span>
              <span>✓ Free draft exports</span>
            </div>
          </div>
        </section>

        {user && projectLoading && (
          <section aria-label="Loading your recent project" className="animate-pulse rounded-2xl border border-slate-200 bg-white p-6">
            <div className="h-4 w-48 rounded bg-slate-200" />
            <div className="mt-4 h-6 w-2/3 rounded bg-slate-100" />
          </section>
        )}

        {user && projectLoadError && (
          <section role="status" className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-amber-900">{projectLoadError}</p>
            <Link href="/dashboard" className="shrink-0 text-sm font-bold text-amber-900 underline underline-offset-4">
              Open My Projects
            </Link>
          </section>
        )}

        {user && !projectLoading && !projectLoadError && resumeProject && (
          <section aria-labelledby="resume-project-heading" className="rounded-2xl border border-blue-200 bg-white p-6 shadow-sm sm:flex sm:items-center sm:justify-between sm:gap-8">
            <div className="min-w-0">
              <p className="mb-2 text-xs font-bold uppercase tracking-[0.16em] text-blue-700">
                Pick up where you left off
              </p>
              <h2 id="resume-project-heading" className="truncate text-xl font-extrabold text-slate-950 sm:text-2xl">
                {resumeProject.topic}
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                {resumeProject.course || "Research project"} · {resumeProject.progress}% complete
              </p>
              <div className="mt-4 h-2 max-w-md overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600"
                  style={{ width: `${resumeProject.progress}%` }}
                />
              </div>
            </div>
            <Link
              href={`/workspace?id=${encodeURIComponent(resumeProject.id)}`}
              className="mt-5 inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-blue-700 px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-blue-800 sm:mt-0"
            >
              Continue editing <span aria-hidden="true" className="ml-2">→</span>
            </Link>
          </section>
        )}

        <section aria-labelledby="tools-heading" className="py-2">
          <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="tools-heading" className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">
                What would you like to do?
              </h2>
              <p className="mt-1 text-sm text-slate-600">Pick a starting point. You can come back to the other tools anytime.</p>
            </div>
            {user && (
              <Link href="/dashboard" className="text-sm font-bold text-blue-700 hover:text-blue-900">
                View all projects →
              </Link>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <article className="group flex flex-col !rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-all hover:-translate-y-1 hover:border-blue-300 hover:shadow-lg">
              <span className="mb-5 inline-flex h-12 w-12 items-center justify-center !rounded-xl bg-blue-50 text-xl text-blue-700" aria-hidden="true">✎</span>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-blue-700">01 · Start here</p>
              <h3 className="mt-2 text-xl font-extrabold text-slate-950">Write your research</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
                Add your topic and university guide. Draft, edit, and export your project in one workspace.
              </p>
              <button
                type="button"
                onClick={() => handleActionClick(resumeProject
                  ? `/workspace?id=${encodeURIComponent(resumeProject.id)}`
                  : "/workspace")}
                className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 self-start !rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-blue-800"
              >
                {resumeProject ? "Continue project" : "Start a project"} <span aria-hidden="true">→</span>
              </button>
            </article>

            <article className="group flex flex-col !rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-all hover:-translate-y-1 hover:border-cyan-300 hover:shadow-lg">
              <span className="mb-5 inline-flex h-12 w-12 items-center justify-center !rounded-xl bg-cyan-50 text-xl text-cyan-700" aria-hidden="true">✓</span>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-cyan-700">02 · Review</p>
              <h3 className="mt-2 text-xl font-extrabold text-slate-950">Check your writing</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
                Review similarity reports and improve clarity while preserving your meaning and citations.
              </p>
              <Link
                href="/originality"
                className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 self-start !rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-2.5 text-sm font-bold text-cyan-900 transition-colors hover:bg-cyan-100"
              >
                Review writing <span aria-hidden="true">→</span>
              </Link>
            </article>

            <article className="group flex flex-col !rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-all hover:-translate-y-1 hover:border-amber-300 hover:shadow-lg">
              <span className="mb-5 inline-flex h-12 w-12 items-center justify-center !rounded-xl bg-amber-50 text-xl text-amber-700" aria-hidden="true">⌁</span>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-amber-700">03 · Field work</p>
              <h3 className="mt-2 text-xl font-extrabold text-slate-950">Collect responses</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
                Turn a questionnaire into a shareable link and review submitted responses.
              </p>
              <button
                type="button"
                onClick={() => handleActionClick("/data-collector")}
                className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 self-start !rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-900 transition-colors hover:bg-amber-100"
              >
                Open Data Collector <span aria-hidden="true">→</span>
              </button>
            </article>
          </div>
        </section>
      </div>

      <AuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        onSuccess={handleAuthSuccess}
        initializing={false}
      />
    </div>
  );
}
