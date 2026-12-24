import { createHash, randomUUID } from "crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const collectionStatuses = ["draft", "submitted", "in_review", "reviewed"] as const;
type CollectionStatus = (typeof collectionStatuses)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProjectId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128 && !value.includes("/");
}

function getOwnedProjectRef(projectId: string) {
  return getAdminDb().collection("projects").doc(projectId);
}

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const url = new URL(req.url);
    const projectId = url.searchParams.get("projectId");
    if (!isProjectId(projectId)) {
      return NextResponse.json({ error: "A valid project ID is required." }, { status: 400 });
    }
    const projectRef = getOwnedProjectRef(projectId);
    const projectSnapshot = await projectRef.get();
    if (!projectSnapshot.exists) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const project = projectSnapshot.data()!;
    if (project.userId !== userId && project.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }
    const collectionId = url.searchParams.get("collectionId");
    if (collectionId !== null) {
      if (!/^[0-9a-f-]{36}$/i.test(collectionId)) {
        return NextResponse.json({ error: "A valid collection ID is required." }, { status: 400 });
      }
      const collectionSnapshot = await projectRef.collection("supervisorCollections").doc(collectionId).get();
      const collectionData = collectionSnapshot.data();
      if (!collectionSnapshot.exists || (collectionData?.userId !== userId && collectionData?.ownerId !== userId)) {
        return NextResponse.json({ error: "Supervisor collection not found." }, { status: 404 });
      }
      const [sectionSnapshots, feedbackSnapshots] = await Promise.all([
        collectionSnapshot.ref.collection("sections").get(),
        collectionSnapshot.ref.collection("feedback").get(),
      ]);
      return NextResponse.json({
        collection: {
          id: collectionSnapshot.id,
          name: collectionData.name,
          status: collectionData.status,
          notes: collectionData.notes || "",
          summary: collectionData.summary || "",
          sections: sectionSnapshots.docs
            .map((section) => ({ ...section.data(), key: section.id } as Record<string, unknown>))
            .sort((left, right) => Number(left.order) - Number(right.order)),
          feedbackItems: feedbackSnapshots.docs.map((feedback) => ({
            ...feedback.data(),
            createdAt: feedback.data().createdAt?.toDate?.()?.toISOString?.() || null,
          })),
          citationStyle: collectionData.citationStyle || null,
        },
      });
    }
    const snapshots = await projectRef.collection("supervisorCollections").get();
    const collections = snapshots.docs
      .filter((snapshot) => snapshot.data().userId === userId || snapshot.data().ownerId === userId)
      .map((snapshot) => {
        const data = snapshot.data();
        return {
          id: snapshot.id,
          name: data.name,
          status: data.status,
          notes: data.notes,
          sectionCount: Number(data.sectionCount) || 0,
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null,
          updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() || null,
        };
      });
    return NextResponse.json({ collections });
  } catch (error) {
    console.error("Supervisor collection list failed:", error);
    return NextResponse.json({ error: "Unable to load supervisor collections." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "The collection request must contain valid JSON." }, { status: 400 });
    }
    if (
      !isRecord(body) ||
      !isProjectId(body.projectId) ||
      typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 120 ||
      (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 5_000)) ||
      (body.summary !== undefined && (typeof body.summary !== "string" || body.summary.length > 10_000)) ||
      !Array.isArray(body.sectionKeys) ||
      body.sectionKeys.length < 1 ||
      body.sectionKeys.length > 20 ||
      !body.sectionKeys.every((key) => typeof key === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(key)) ||
      new Set(body.sectionKeys).size !== body.sectionKeys.length
    ) {
      return NextResponse.json({ error: "Provide a name and 1 to 20 unique section keys." }, { status: 400 });
    }

    const db = getAdminDb();
    const projectRef = getOwnedProjectRef(body.projectId);
    const collectionId = randomUUID();
    const collectionRef = projectRef.collection("supervisorCollections").doc(collectionId);
    const sectionRefs = (body.sectionKeys as string[]).map((key) =>
      projectRef.collection("sections").doc(key)
    );
    const collectionName = (body.name as string).trim();
    const collectionNotes = typeof body.notes === "string" ? body.notes.trim() : "";
    const collectionSummary = typeof body.summary === "string" ? body.summary.trim() : "";
    const collectionData = await db.runTransaction(async (transaction) => {
      const projectSnapshot = await transaction.get(projectRef);
      if (!projectSnapshot.exists) throw new Error("PROJECT_NOT_FOUND");
      const project = projectSnapshot.data()!;
      if (project.userId !== userId && project.ownerId !== userId) throw new Error("PROJECT_FORBIDDEN");
      const sectionSnapshots = await Promise.all(sectionRefs.map((ref) => transaction.get(ref)));
      const sections = sectionSnapshots.map((snapshot, index) => {
        const sectionKey = body.sectionKeys[index] as string;
        const contentText = project.content?.[sectionKey];
        if (typeof contentText !== "string" || !contentText.trim()) {
          throw new Error("SECTION_CONTENT_MISSING");
        }
        const contentJson = snapshot.data()?.contentJson || null;
        if (contentJson && Buffer.byteLength(JSON.stringify(contentJson), "utf8") > 900_000) {
          throw new Error("SECTION_TOO_LARGE");
        }
        if (!contentJson && Buffer.byteLength(contentText, "utf8") > 900_000) {
          throw new Error("SECTION_TOO_LARGE");
        }
        const sectionProfile = project.guidelinesProfile?.sections?.find(
          (section: { id?: unknown }) => section.id === sectionKey
        );
        const legacySection = project.guidelines?.structure?.find(
          (section: { key?: unknown; id?: unknown }) => section.key === sectionKey || section.id === sectionKey
        );
        const contentHash = createHash("sha256")
          .update(contentJson ? JSON.stringify(contentJson) : contentText)
          .digest("hex");
        return {
          key: sectionKey,
          title: sectionProfile?.title || legacySection?.label || legacySection?.title || sectionKey,
          contentText: contentJson ? contentText.slice(0, 5_000) : contentText,
          contentTextTruncated: Boolean(contentJson && contentText.length > 5_000),
          contentJson,
          version: Number(snapshot.data()?.version) || 0,
          contentHash,
          snapshotAt: Timestamp.now(),
        };
      });
      if (Buffer.byteLength(JSON.stringify(sections), "utf8") > 4_500_000) {
        throw new Error("COLLECTION_TOO_LARGE");
      }
      const data = {
        userId,
        projectId: body.projectId,
        name: collectionName,
        notes: collectionNotes,
        summary: collectionSummary,
        status: "draft" as CollectionStatus,
        sectionCount: sections.length,
        formattingRules: project.guidelinesProfile?.formattingRules || {},
        citationStyle: project.guidelinesProfile?.citationStyle || null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        version: 1,
      };
      transaction.create(collectionRef, data);
      sections.forEach((section, index) => {
        const sectionRef = collectionRef.collection("sections").doc(section.key);
        transaction.create(sectionRef, { ...section, order: index });
      });
      return data;
    });
    return NextResponse.json({
      collection: {
        id: collectionId,
        name: collectionData.name,
        status: collectionData.status,
        sectionCount: collectionData.sectionCount,
      },
    }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === "PROJECT_NOT_FOUND") {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    if (error instanceof Error && error.message === "PROJECT_FORBIDDEN") {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }
    if (error instanceof Error && error.message === "SECTION_CONTENT_MISSING") {
      return NextResponse.json({ error: "Every selected section must have saved content." }, { status: 400 });
    }
    if (error instanceof Error && error.message === "COLLECTION_TOO_LARGE") {
      return NextResponse.json({ error: "This review pack is too large. Select fewer sections." }, { status: 413 });
    }
    if (error instanceof Error && error.message === "SECTION_TOO_LARGE") {
      return NextResponse.json({ error: "A selected editor section is too large to snapshot." }, { status: 413 });
    }
    console.error("Supervisor collection creation failed:", error);
    return NextResponse.json({ error: "Unable to create the supervisor collection." }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const body = await req.json();
    if (!isRecord(body) || !isProjectId(body.projectId) ||
      typeof body.collectionId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.collectionId) ||
      typeof body.action !== "string") {
      return NextResponse.json({ error: "A valid collection update is required." }, { status: 400 });
    }
    const collectionRef = getOwnedProjectRef(body.projectId)
      .collection("supervisorCollections").doc(body.collectionId);
    const result = await getAdminDb().runTransaction(async (transaction) => {
      const snapshot = await transaction.get(collectionRef);
      if (!snapshot.exists || (snapshot.data()?.userId !== userId && snapshot.data()?.ownerId !== userId)) return { status: "not_found" as const };
      const collectionData = snapshot.data()!;
      const update: Record<string, unknown> = {
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (body.action === "set-status") {
        if (!collectionStatuses.includes(body.status as CollectionStatus)) {
          throw new Error("INVALID_COLLECTION_STATUS");
        }
        update.status = body.status;
      } else if (body.action === "add-feedback") {
        if (typeof body.comment !== "string" || !body.comment.trim() || body.comment.length > 5_000) {
          throw new Error("INVALID_FEEDBACK");
        }
        const feedbackSnapshot = await transaction.get(collectionRef.collection("feedback"));
        if (feedbackSnapshot.size >= 200) throw new Error("TOO_MANY_FEEDBACK_ITEMS");
        const sectionKey = body.sectionKey;
        if (sectionKey !== undefined) {
          if (typeof sectionKey !== "string" ||
            !(await transaction.get(collectionRef.collection("sections").doc(sectionKey))).exists) {
            throw new Error("INVALID_FEEDBACK_SECTION");
          }
        }
        const feedbackRef = collectionRef.collection("feedback").doc(randomUUID());
        transaction.create(feedbackRef, {
          userId,
          sectionKey: sectionKey || null,
          comment: body.comment.trim(),
          status: "open",
          createdAt: Timestamp.now(),
        });
      } else if (body.action === "resolve-feedback") {
        if (typeof body.feedbackId !== "string") throw new Error("INVALID_FEEDBACK_ID");
        const feedbackRef = collectionRef.collection("feedback").doc(body.feedbackId);
        const feedbackSnapshot = await transaction.get(feedbackRef);
        if (!feedbackSnapshot.exists || (feedbackSnapshot.data()?.userId !== userId && feedbackSnapshot.data()?.ownerId !== userId)) {
          throw new Error("FEEDBACK_NOT_FOUND");
        }
        transaction.update(feedbackRef, { status: "resolved" });
      } else {
        throw new Error("INVALID_COLLECTION_ACTION");
      }
      transaction.update(collectionRef, update);
      return { status: "updated" as const };
    });
    if (result.status === "not_found") {
      return NextResponse.json({ error: "Supervisor collection not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "";
    if (errorMessage === "INVALID_COLLECTION_STATUS" || errorMessage === "INVALID_FEEDBACK" ||
      errorMessage === "INVALID_FEEDBACK_SECTION" || errorMessage === "INVALID_FEEDBACK_ID" ||
      errorMessage === "INVALID_COLLECTION_ACTION") {
      return NextResponse.json({ error: "The collection update is invalid." }, { status: 400 });
    }
    if (errorMessage === "TOO_MANY_FEEDBACK_ITEMS") {
      return NextResponse.json({ error: "This collection has reached its feedback limit." }, { status: 409 });
    }
    if (errorMessage === "FEEDBACK_NOT_FOUND") {
      return NextResponse.json({ error: "Feedback item not found." }, { status: 404 });
    }
    console.error("Supervisor collection update failed:", error);
    return NextResponse.json({ error: "Unable to update this supervisor collection." }, { status: 500 });
  }
}
