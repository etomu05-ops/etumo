import { createHash } from "crypto";
import { NextResponse } from "next/server";
import * as docx from "docx";
import { getAdminDb } from "@/lib/firebase-admin";
import { getSafeFormattingRules } from "@/lib/guidelines-profile";
import { normalizeDocumentSettings } from "@/lib/document-settings";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { plainTextToEditorDocument } from "@/lib/editor-content";
import { TiptapDocxConversionError, tiptapToDocx } from "@/lib/tiptapToDocx";
import {
  CreditLedgerError,
  getCreditBalance,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from "@/lib/credits";
import { CREDIT_PACKAGES, OPERATION_TARIFFS } from "@/lib/pricing";
import type { GuidelinesFormattingRules } from "@/types";

interface ExportSection {
  key: string;
  text: string;
  contentJson?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(req: Request) {
  let reservationId: string | null = null;
  let settled = false;
  let userId: string | null = null;
  let documentFormatting: GuidelinesFormattingRules = {};
  let documentSettings = normalizeDocumentSettings(null);

  try {
    const body: unknown = await req.json();
    if (!isRecord(body)) {
      return NextResponse.json({ error: "A valid export request is required." }, { status: 400 });
    }

    const {
      projectId,
      chapterKey,
      isFullDocument,
      rawText,
      rawTitle,
      mode = "watermarked",
    } = body;
    if (mode !== "watermarked" && mode !== "clean") {
      return NextResponse.json({ error: "Export mode must be 'watermarked' or 'clean'." }, { status: 400 });
    }
    if (rawTitle !== undefined && (typeof rawTitle !== "string" || rawTitle.length > 200)) {
      return NextResponse.json({ error: "Document title must be 200 characters or fewer." }, { status: 400 });
    }

    userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    let applyWatermark = mode === "watermarked";
    let sections: ExportSection[] = [];

    if (rawText !== undefined) {
      if (typeof rawText !== "string" || !rawText.trim() || rawText.length > 1_000_000) {
        return NextResponse.json({ error: "Document text must contain 1 to 1,000,000 characters." }, { status: 400 });
      }

      sections = [{ key: "document", text: rawText }];
      if (mode === "clean") {
        const idempotencyKey = req.headers.get("Idempotency-Key");
        if (!idempotencyKey) {
          return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
        }
        const contentHash = createHash("sha256").update(rawText).digest("hex");
        const reservation = await reserveCredits({
          userId,
          amount: OPERATION_TARIFFS.cleanFullDocumentExport,
          operation: `clean-raw-document:${contentHash}`,
          idempotencyKey,
        });
        reservationId = reservation.reservationId;
        if (!reservation.isNew) {
          if (reservation.status === "settled") {
            settled = true;
          } else {
            return NextResponse.json(
              { error: "This operation is already in progress. Retry with the same idempotency key." },
              { status: 409 }
            );
          }
        }
      }
    } else {
      if (
        typeof projectId !== "string" ||
        !projectId.trim() ||
        projectId.includes("/") ||
        typeof chapterKey !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(chapterKey) ||
        typeof isFullDocument !== "boolean"
      ) {
        return NextResponse.json({ error: "Missing required export fields." }, { status: 400 });
      }

      const projectRef = getAdminDb().collection("projects").doc(projectId);
      const projectSnapshot = await projectRef.get();
      if (!projectSnapshot.exists) {
        return NextResponse.json({ error: "Project not found." }, { status: 404 });
      }

      const project = projectSnapshot.data()!;
      if (project.userId !== userId && project.ownerId !== userId) {
        return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
      }

      documentFormatting = getSafeFormattingRules(project.guidelinesProfile?.formattingRules) || {};
      documentSettings = normalizeDocumentSettings(project.documentSettings);
      const content = isRecord(project.content) ? project.content : {};
      const profileSections = Array.isArray(project.guidelinesProfile?.sections)
        ? project.guidelinesProfile.sections.map((section: { id: string }) => ({ key: section.id }))
        : null;
      const legacySections = Array.isArray(project.guidelines?.structure)
        ? project.guidelines.structure.map((section: { key: string }) => ({ key: section.key }))
        : null;
      const exportStructure = profileSections?.length
        ? profileSections
        : legacySections?.length
          ? legacySections
          : Object.keys(content).map((key) => ({ key }));
      const sectionKeys = isFullDocument
        ? exportStructure.map(({ key }: { key: string }) => key).filter((key: string) => key !== "guidelines")
        : [chapterKey];

      if (
        isFullDocument &&
        !Object.values(content).some((value) => typeof value === "string" && value.trim())
      ) {
        return NextResponse.json({ error: "There is no document content to export." }, { status: 404 });
      }

      const sectionSnapshots = await Promise.all(
        sectionKeys.map((key: string) => projectRef.collection("sections").doc(key).get())
      );
      sections = sectionKeys.flatMap((key: string, index: number) => {
        const text = content[key];
        if (typeof text !== "string" || !text.trim()) return [];
        return [{
          key,
          text,
          contentJson: sectionSnapshots[index].data()?.contentJson,
        }];
      });
      if (!sections.length) {
        return NextResponse.json({ error: "No document content is available to export." }, { status: 404 });
      }

      const cleanExport = mode === "clean";
      if (cleanExport) {
        const idempotencyKey = req.headers.get("Idempotency-Key");
        if (!idempotencyKey) {
          return NextResponse.json({ error: "Idempotency-Key header is required." }, { status: 400 });
        }
        const contentHash = createHash("sha256")
          .update(JSON.stringify(isFullDocument ? content : content[chapterKey]))
          .digest("hex");
        const amount = isFullDocument
          ? OPERATION_TARIFFS.cleanFullDocumentExport
          : OPERATION_TARIFFS.cleanSingleSectionExport;
        const operation = isFullDocument
          ? `clean-full-export:${projectId}:${contentHash}`
          : `clean-section-export:${projectId}:${chapterKey}:${contentHash}`;
        const reservation = await reserveCredits({
          userId,
          amount,
          operation,
          idempotencyKey,
        });
        reservationId = reservation.reservationId;
        if (!reservation.isNew) {
          if (reservation.status === "settled") {
            settled = true;
          } else {
            return NextResponse.json(
              { error: "This operation is already in progress. Retry with the same idempotency key." },
              { status: 409 }
            );
          }
        }
      }
    }

    const children: Array<docx.Paragraph | docx.Table> = [];
    if (typeof rawTitle === "string" && rawTitle.trim()) {
      children.push(new docx.Paragraph({
        children: [new docx.TextRun({ text: rawTitle.trim(), bold: true })],
        heading: docx.HeadingLevel.TITLE,
      }));
    }

    let appendedSections = 0;
    for (const section of sections) {
      const blocks = await tiptapToDocx(
        section.contentJson || plainTextToEditorDocument(section.text),
        { formatting: documentFormatting }
      );
      if (blocks.length > 0 && appendedSections > 0) {
        children.push(new docx.Paragraph({ text: "", pageBreakBefore: true }));
      }
      children.push(...blocks);
      if (blocks.length > 0) appendedSections += 1;
    }
    if (!children.length) {
      return NextResponse.json({ error: "No document content is available to export." }, { status: 404 });
    }

    const headerParagraphs: docx.Paragraph[] = [];
    if (applyWatermark) {
      headerParagraphs.push(new docx.Paragraph({
        alignment: docx.AlignmentType.CENTER,
        children: [new docx.TextRun({
              text: "ETOMU.COM FREE EVALUATION COPY",
              color: "D97706",
              bold: true,
              size: 22,
              font: "Arial",
        })],
      }));
    }
    if (documentSettings.headerText) {
      headerParagraphs.push(new docx.Paragraph({
        alignment: docx.AlignmentType.CENTER,
        children: [new docx.TextRun({
          text: documentSettings.headerText,
          ...(documentFormatting.fontFamily && { font: documentFormatting.fontFamily }),
          ...(documentFormatting.fontSizePt !== undefined && {
            size: Math.round(documentFormatting.fontSizePt * 2),
          }),
        })],
      }));
    }
    const header = headerParagraphs.length
      ? new docx.Header({ children: headerParagraphs })
      : undefined;
    const footerRuns: docx.TextRun[] = [];
    if (applyWatermark) {
      footerRuns.push(new docx.TextRun({
        text: "ETOMU.COM FREE EVALUATION COPY · ",
        color: "D97706",
        bold: true,
        size: 20,
        font: "Arial",
      }));
    }
    if (documentSettings.footerText) {
      footerRuns.push(new docx.TextRun({
        text: `${footerRuns.length ? " " : ""}${documentSettings.footerText}`,
        ...(documentFormatting.fontFamily && { font: documentFormatting.fontFamily }),
        ...(documentFormatting.fontSizePt !== undefined && {
          size: Math.round(documentFormatting.fontSizePt * 2),
        }),
      }));
    }
    if (documentSettings.showPageNumbers) {
      footerRuns.push(new docx.TextRun({
        children: [docx.PageNumber.CURRENT],
        ...(documentFormatting.fontFamily && { font: documentFormatting.fontFamily }),
        ...(documentFormatting.fontSizePt !== undefined && {
          size: Math.round(documentFormatting.fontSizePt * 2),
        }),
      }));
    }
    const footer = footerRuns.length
      ? new docx.Footer({
          children: [new docx.Paragraph({ alignment: docx.AlignmentType.CENTER, children: footerRuns })],
        })
      : undefined;

    const margins = documentFormatting.marginsInches;
    const buffer = await docx.Packer.toBuffer(new docx.Document({
      creator: "Etomu Research",
      title: typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : "Research Document",
      sections: [{
        properties: {
          page: {
            ...(margins && {
              margin: {
                ...(margins.top !== undefined && { top: Math.round(margins.top * 1440) }),
                ...(margins.right !== undefined && { right: Math.round(margins.right * 1440) }),
                ...(margins.bottom !== undefined && { bottom: Math.round(margins.bottom * 1440) }),
                ...(margins.left !== undefined && { left: Math.round(margins.left * 1440) }),
              },
            }),
            ...(documentSettings.showPageNumbers && {
              pageNumbers: {
                start: documentSettings.pageNumberStart,
                formatType: docx.NumberFormat.DECIMAL,
              },
            }),
          },
        },
        ...(header && { headers: { default: header } }),
        ...(footer && { footers: { default: footer } }),
        children,
      }],
    }));

    if (reservationId && !settled) {
      await settleCredits(userId, reservationId, { exported: true });
      settled = true;
    }
    const balances = await getCreditBalance(userId);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": 'attachment; filename="Etomu_Research_Document.docx"',
        "X-Credit-Balance": String(balances.creditBalance),
      },
    });
  } catch (error) {
    console.error("Export API Error:", error);
    if (reservationId && userId && !settled) {
      try {
        await releaseCredits(userId, reservationId);
      } catch (releaseError) {
        console.error("Failed to release export credits:", releaseError);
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
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
