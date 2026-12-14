import { randomUUID } from "crypto";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAdminDb, getAdminStorageBucket } from "@/lib/firebase-admin";
import { DOCX_MIME_TYPE } from "@/lib/docx-text";
import {
  MAX_RESEARCH_DOCUMENT_BYTES,
  parseResearchDocument,
  ResearchDocumentValidationError,
} from "@/lib/research-documents";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isProjectId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128 && !value.includes("/");
}

async function getOwnedProject(projectId: string, userId: string) {
  const projectRef = getAdminDb().collection("projects").doc(projectId);
  const snapshot = await projectRef.get();
  if (!snapshot.exists) return { response: NextResponse.json({ error: "Project not found." }, { status: 404 }) };
  const project = snapshot.data()!;
  if (project.userId !== userId && project.ownerId !== userId) {
    return { response: NextResponse.json({ error: "You do not have access to this project." }, { status: 403 }) };
  }
  return { projectRef };
}

function serializeDocument(id: string, value: DocumentData) {
  return {
    id,
    name: value.name,
    mimeType: value.mimeType,
    sizeBytes: value.sizeBytes,
    pageCount: value.pageCount,
    wordCount: value.wordCount,
    createdAt: value.createdAt?.toDate?.()?.toISOString?.() || null,
  };
}

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const projectId = new URL(req.url).searchParams.get("projectId");
    if (!isProjectId(projectId)) {
      return NextResponse.json({ error: "A valid project ID is required." }, { status: 400 });
    }
    const owned = await getOwnedProject(projectId, userId);
    if ("response" in owned) return owned.response;
    const snapshot = await owned.projectRef.collection("researchDocuments").get();
    return NextResponse.json({
      documents: snapshot.docs
        .filter((document) => document.data().userId === userId)
        .map((document) => serializeDocument(document.id, document.data())),
    });
  } catch (error) {
    console.error("Research document list failed:", error);
    return NextResponse.json({ error: "Unable to load research documents." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let uploadedPaths: string[] = [];
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const contentLength = Number(req.headers.get("content-length") || 0);
    if (contentLength > MAX_RESEARCH_DOCUMENT_BYTES + 128_000) {
      return NextResponse.json({ error: "Research documents must be 10 MB or smaller." }, { status: 413 });
    }
    const formData = await req.formData();
    const projectId = formData.get("projectId");
    const file = formData.get("file");
    if (!isProjectId(projectId) || !file || typeof file === "string") {
      return NextResponse.json({ error: "A project ID and research document are required." }, { status: 400 });
    }
    if (!file.size || file.size > MAX_RESEARCH_DOCUMENT_BYTES) {
      return NextResponse.json({ error: "Research documents must be between 1 byte and 10 MB." }, { status: 413 });
    }
    const owned = await getOwnedProject(projectId, userId);
    if ("response" in owned) return owned.response;

    const name = file.name.replace(/[^\w .()-]/g, "_").trim().slice(0, 160) || "research-document";
    const extension = name.toLowerCase().split(".").pop();
    const mimeType = extension === "pdf" ? "application/pdf"
      : extension === "txt" ? "text/plain"
        : extension === "docx" ? DOCX_MIME_TYPE
        : "";
    if (!mimeType) {
      return NextResponse.json({ error: "Only PDF, DOCX, and UTF-8 plain text documents are supported." }, { status: 415 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const parsed = await parseResearchDocument(buffer, mimeType);
    const id = randomUUID();
    const sourcePath = `users/${userId}/research-documents/${id}/source`;
    const textPath = `users/${userId}/research-documents/${id}/extracted.txt`;
    const bucket = getAdminStorageBucket();
    uploadedPaths = [sourcePath, textPath];
    await bucket.file(sourcePath).save(buffer, {
      resumable: false,
      metadata: {
        contentType: mimeType,
        metadata: { userId, projectId, documentId: id },
      },
    });
    await bucket.file(textPath).save(Buffer.from(parsed.text, "utf8"), {
      resumable: false,
      metadata: {
        contentType: "text/plain; charset=utf-8",
        metadata: { userId, projectId, documentId: id },
      },
    });
    const record = {
      userId,
      projectId,
      name,
      mimeType,
      sizeBytes: file.size,
      pageCount: parsed.pageCount,
      wordCount: parsed.wordCount,
      storagePath: sourcePath,
      extractedTextPath: textPath,
      createdAt: FieldValue.serverTimestamp(),
    };
    await owned.projectRef.collection("researchDocuments").doc(id).create(record);
    return NextResponse.json({ document: serializeDocument(id, { ...record, createdAt: null }) }, { status: 201 });
  } catch (error) {
    if (uploadedPaths.length) {
      try {
        const bucket = getAdminStorageBucket();
        await Promise.all(uploadedPaths.map((path) =>
          bucket.file(path).delete({ ignoreNotFound: true }).catch((cleanupError) => {
            console.error("Research document upload cleanup failed:", cleanupError);
          })
        ));
      } catch (cleanupError) {
        console.error("Research document upload cleanup failed:", cleanupError);
      }
    }
    if (error instanceof ResearchDocumentValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Research document upload failed:", error);
    return NextResponse.json({ error: "Unable to store this research document." }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const body = await req.json();
    if (!isProjectId(body?.projectId) || typeof body?.documentId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(body.documentId)) {
      return NextResponse.json({ error: "A valid project and document ID are required." }, { status: 400 });
    }
    const owned = await getOwnedProject(body.projectId, userId);
    if ("response" in owned) return owned.response;
    const documentRef = owned.projectRef.collection("researchDocuments").doc(body.documentId);
    const documentSnapshot = await documentRef.get();
    if (!documentSnapshot.exists || documentSnapshot.data()?.userId !== userId) {
      return NextResponse.json({ error: "Research document not found." }, { status: 404 });
    }
    const document = documentSnapshot.data()!;
    const expectedPrefix = `users/${userId}/research-documents/${body.documentId}`;
    if (
      document.projectId !== body.projectId ||
      document.storagePath !== `${expectedPrefix}/source` ||
      document.extractedTextPath !== `${expectedPrefix}/extracted.txt`
    ) {
      return NextResponse.json({ error: "Research document metadata is invalid." }, { status: 409 });
    }
    const bucket = getAdminStorageBucket();
    await Promise.all([
      bucket.file(document.storagePath).delete({ ignoreNotFound: true }),
      bucket.file(document.extractedTextPath).delete({ ignoreNotFound: true }),
    ]);
    await documentRef.delete();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Research document deletion failed:", error);
    return NextResponse.json({ error: "Unable to delete this research document." }, { status: 500 });
  }
}
