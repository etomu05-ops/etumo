import { NextResponse } from "next/server";
import { getAdminDb, getAdminStorageBucket } from "@/lib/firebase-admin";
import { DOCX_MIME_TYPE } from "@/lib/docx-text";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isProjectId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128 && !value.includes("/");
}

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

    const url = new URL(req.url);
    const projectId = url.searchParams.get("projectId");
    const documentId = url.searchParams.get("documentId");
    if (!isProjectId(projectId) || !documentId || !/^[0-9a-f-]{36}$/i.test(documentId)) {
      return NextResponse.json({ error: "A valid project and document ID are required." }, { status: 400 });
    }

    const projectRef = getAdminDb().collection("projects").doc(projectId);
    const projectSnapshot = await projectRef.get();
    const project = projectSnapshot.data();
    if (!projectSnapshot.exists || (project?.userId !== userId && project?.ownerId !== userId)) {
      return NextResponse.json({ error: "Research document not found." }, { status: 404 });
    }

    const documentSnapshot = await projectRef.collection("researchDocuments").doc(documentId).get();
    const document = documentSnapshot.data();
    const expectedPath = `users/${userId}/research-documents/${documentId}/source`;
    if (
      !documentSnapshot.exists ||
      document?.userId !== userId ||
      document.projectId !== projectId ||
      document.storagePath !== expectedPath ||
      !["application/pdf", "text/plain", DOCX_MIME_TYPE].includes(document.mimeType) ||
      typeof document.name !== "string"
    ) {
      return NextResponse.json({ error: "Research document not found." }, { status: 404 });
    }

    const [file] = await getAdminStorageBucket().file(expectedPath).download();
    const filename = document.name.replace(/[\r\n"\\]/g, "_");
    return new NextResponse(new Uint8Array(file), {
      headers: {
        "Content-Type": document.mimeType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("Research document download failed:", error);
    return NextResponse.json({ error: "Unable to download this research document." }, { status: 500 });
  }
}
