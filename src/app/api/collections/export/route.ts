import * as docx from "docx";
import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { getSafeFormattingRules } from "@/lib/guidelines-profile";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { plainTextToEditorDocument } from "@/lib/editor-content";
import { getDocxDefaultStyles, TiptapDocxConversionError, tiptapToDocx } from "@/lib/tiptapToDocx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface CollectionSection {
  key: string;
  title: string;
  contentText: string;
  order: number;
  contentJson?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(req: Request) {
  let reservationId: string | null = null;
  let settled = false;
  let userId: string | null = null;
  try {
    userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    const body = await req.json();
    if (!isRecord(body) || typeof body.projectId !== "string" ||
      !body.projectId.trim() || body.projectId.length > 128 || body.projectId.includes("/") ||
      typeof body.collectionId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.collectionId) ||
      (body.mode !== "watermarked" && body.mode !== "clean")) {
      return NextResponse.json({ error: "A valid collection export request is required." }, { status: 400 });
    }

    const projectRef = getAdminDb().collection("projects").doc(body.projectId);
    const projectSnapshot = await projectRef.get();
    if (!projectSnapshot.exists) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const project = projectSnapshot.data()!;
    if (project.userId !== userId && project.ownerId !== userId) {
      return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    }
    const collectionRef = projectRef.collection("supervisorCollections").doc(body.collectionId);
    const collectionSnapshot = await collectionRef.get();
    const collectionData = collectionSnapshot.data();
    if (!collectionSnapshot.exists || collectionData?.ownerId !== userId) {
      return NextResponse.json({ error: "Supervisor collection not found." }, { status: 404 });
    }
    const [sectionSnapshots, feedbackSnapshots] = await Promise.all([
      collectionRef.collection("sections").get(),
      collectionRef.collection("feedback").get(),
    ]);
    const sections = sectionSnapshots.docs
      .map((snapshot) => ({ ...snapshot.data(), key: snapshot.id } as CollectionSection))
      .sort((left, right) => left.order - right.order);
    if (!Array.isArray(sections) || sections.length === 0 || sections.length > 20) {
      return NextResponse.json({ error: "This collection does not contain exportable sections." }, { status: 400 });
    }

    if (body.mode === "clean") {
      const idempotencyKey = req.headers.get("Idempotency-Key");
      if (!idempotencyKey) {
        return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
      }
      const reservation = await reserveCredits({
        userId,
        amount: OPERATION_TARIFFS.cleanFullDocumentExport,
        operation: `clean-collection-export:${body.projectId}:${body.collectionId}`,
        idempotencyKey,
      });
      reservationId = reservation.reservationId;
      if (!reservation.isNew) {
        if (reservation.status === "settled" && reservation.result) {
          settled = true;
        } else {
          return NextResponse.json(
            { error: "This operation is already in progress. Retry with the same idempotency key." },
            { status: 409 }
          );
        }
      }
    }

    const formatting = getSafeFormattingRules(collectionData.formattingRules) || {};
    const children: Array<docx.Paragraph | docx.Table> = [];
    children.push(new docx.Paragraph({
      text: collectionData.name,
      heading: docx.HeadingLevel.TITLE,
      alignment: docx.AlignmentType.CENTER,
      spacing: { after: 360 },
    }));
    children.push(new docx.Paragraph({
      text: `Review status: ${String(collectionData.status).replace(/_/g, " ")}`,
      alignment: docx.AlignmentType.CENTER,
      spacing: { after: 240 },
    }));
    if (typeof collectionData.summary === "string" && collectionData.summary.trim()) {
      children.push(new docx.Paragraph({
        text: "Project summary",
        heading: docx.HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 120 },
      }));
      children.push(...await tiptapToDocx(
        plainTextToEditorDocument(collectionData.summary),
        { formatting }
      ));
    }
    if (typeof collectionData.notes === "string" && collectionData.notes.trim()) {
      children.push(new docx.Paragraph({
        children: [new docx.TextRun({ text: "Revision notes: ", bold: true }), new docx.TextRun(collectionData.notes)],
        spacing: { after: 240 },
      }));
    }
    if (typeof collectionData.citationStyle === "string" && collectionData.citationStyle) {
      children.push(new docx.Paragraph({
        children: [new docx.TextRun({ text: "Citation style: ", bold: true }), new docx.TextRun(collectionData.citationStyle)],
        spacing: { after: 240 },
      }));
    }
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index];
      if (index > 0) children.push(new docx.Paragraph({ text: "", pageBreakBefore: true }));
      children.push(new docx.Paragraph({
        text: section.title,
        heading: docx.HeadingLevel.HEADING_1,
        alignment: docx.AlignmentType.CENTER,
        spacing: { before: 240, after: 240 },
      }));
      const content = section.contentJson || plainTextToEditorDocument(section.contentText);
      children.push(...await tiptapToDocx(content, { formatting }));
    }
    const feedbackItems = feedbackSnapshots.docs.map((snapshot) => ({
      ...snapshot.data(),
      id: snapshot.id,
    }));
    if (feedbackItems.length) {
      children.push(new docx.Paragraph({
        text: "Supervisor feedback",
        heading: docx.HeadingLevel.HEADING_1,
        spacing: { before: 360, after: 180 },
      }));
      for (const item of feedbackItems as Array<Record<string, unknown>>) {
        const target = sections.find((section) => section.key === item.sectionKey)?.title || "General";
        const state = item.status === "resolved" ? "Resolved" : "Open";
        children.push(new docx.Paragraph({
          children: [
            new docx.TextRun({ text: `${target} · ${state}: `, bold: true }),
            new docx.TextRun(typeof item.comment === "string" ? item.comment : ""),
          ],
          spacing: { after: 120 },
        }));
      }
    }
    const isWatermarked = body.mode === "watermarked";
    const document = new docx.Document({
      creator: "Etomu Engine",
      title: `${collectionData.name} · Supervisor Review`,
      styles: getDocxDefaultStyles(formatting),
      sections: [{
        properties: {
          page: {
            ...(formatting.marginsInches && {
              margin: {
                ...(formatting.marginsInches.top !== undefined && { top: Math.round(formatting.marginsInches.top * 1440) }),
                ...(formatting.marginsInches.right !== undefined && { right: Math.round(formatting.marginsInches.right * 1440) }),
                ...(formatting.marginsInches.bottom !== undefined && { bottom: Math.round(formatting.marginsInches.bottom * 1440) }),
                ...(formatting.marginsInches.left !== undefined && { left: Math.round(formatting.marginsInches.left * 1440) }),
              },
            }),
            pageNumbers: { start: 1, formatType: docx.NumberFormat.DECIMAL },
          },
        },
        headers: isWatermarked ? {
          default: new docx.Header({
            children: [new docx.Paragraph({
              alignment: docx.AlignmentType.CENTER,
              children: [new docx.TextRun({
                text: "ETOMU.COM FREE EVALUATION COPY",
                color: "D97706",
                bold: true,
                size: 11,
                font: "Arial",
              })],
            })],
          }),
        } : undefined,
        footers: {
          default: new docx.Footer({
            children: [new docx.Paragraph({
              alignment: docx.AlignmentType.CENTER,
              children: [
                ...(isWatermarked ? [new docx.TextRun({
                  text: "ETOMU.COM FREE EVALUATION COPY · ",
                  color: "D97706",
                  bold: true,
                  size: 10,
                  font: "Arial",
                })] : []),
                new docx.TextRun({ children: [docx.PageNumber.CURRENT] }),
              ],
            })],
          }),
        },
        children,
      }],
    });
    const buffer = Buffer.from(await docx.Packer.toBuffer(document));
    if (reservationId && !settled) {
      await settleCredits(
        userId,
        reservationId,
        { exportedCollectionId: body.collectionId },
        undefined
      );
      settled = true;
    }
    const balance = await getCreditBalance(userId);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="Etomu_Supervisor_Collection.docx"`,
        "X-Credit-Balance": String(balance.creditBalance),
      },
    });
  } catch (error) {
    console.error("Supervisor collection export failed:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release collection-export credits:", releaseError);
      }
    }
    if (error instanceof CreditLedgerError) {
      const status = error.code === "INSUFFICIENT_CREDITS" ? 402
        : error.code === "TERMS_REQUIRED" ? 403
          : error.code === "IDEMPOTENCY_CONFLICT" || error.code === "RESERVATION_CLOSED" ? 409
            : 400;
      return NextResponse.json({
        code: error.code,
        error: error.message,
        ...(error.code === "INSUFFICIENT_CREDITS" && { packages: CREDIT_PACKAGES }),
        ...error.details,
      }, { status });
    }
    if (error instanceof TiptapDocxConversionError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    return NextResponse.json({ error: "Unable to export this supervisor collection." }, { status: 500 });
  }
}
