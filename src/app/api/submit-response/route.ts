import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > 4_000_000) {
      return NextResponse.json({ error: "The response is too large to submit." }, { status: 413 });
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "The submission must contain valid JSON." }, { status: 400 });
    }

    if (
      !isRecord(body) ||
      typeof body.instrumentId !== "string" ||
      !body.instrumentId.trim() ||
      body.instrumentId.length > 128 ||
      body.instrumentId.includes("/") ||
      !isRecord(body.answers) ||
      Object.keys(body.answers).length === 0
    ) {
      return NextResponse.json({ error: "Incomplete submission data." }, { status: 400 });
    }

    const instrumentRef = getAdminDb().collection("instruments").doc(body.instrumentId);
    const instrumentSnap = await instrumentRef.get();

    if (!instrumentSnap.exists) {
      return NextResponse.json({ error: "Instrument not found" }, { status: 404 });
    }

    const instrumentData = instrumentSnap.data();
    if (instrumentData?.status !== "active") {
      return NextResponse.json({ error: "This research instrument is not accepting responses." }, { status: 403 });
    }

    const questionCount = instrumentData.questionCount;
    const answerKeys = Object.keys(body.answers);
    let answerBytes = 0;
    const hasValidAnswers = Number.isSafeInteger(questionCount) &&
      questionCount > 0 &&
      questionCount <= 100 &&
      answerKeys.length === questionCount &&
      answerKeys.every((key, index) => {
        const answer = body.answers[key];
        if (key !== String(index + 1) || typeof answer !== "string" || !answer.trim() || answer.length > 8_000) {
          return false;
        }
        answerBytes += Buffer.byteLength(answer, "utf8");
        return answerBytes <= 750_000;
      });
    if (!hasValidAnswers) {
      return NextResponse.json({ error: "Answer every question with valid text before submitting." }, { status: 400 });
    }

    const storedDeadline = instrumentData.deadlineAt?.toDate?.() ||
      (typeof instrumentData.deadline === "string" ? new Date(instrumentData.deadline) : null);
    if (storedDeadline && !Number.isFinite(storedDeadline.getTime())) {
      console.error("Research instrument has an invalid response deadline.", { instrumentId: body.instrumentId });
      return NextResponse.json({ error: "This instrument has an invalid deadline. Contact the researcher." }, { status: 500 });
    }
    if (storedDeadline && Date.now() > storedDeadline.getTime()) {
      return NextResponse.json({ error: "The deadline for this survey has passed." }, { status: 403 });
    }

    const responseRef = await getAdminDb().collection("responses").add({
      instrumentId: body.instrumentId,
      answers: body.answers,
      submittedAt: new Date().toISOString(),
      createdAt: FieldValue.serverTimestamp(),
    });

    return NextResponse.json({ success: true, responseId: responseRef.id }, { status: 200 });

  } catch (error) {
    console.error("Error submitting response:", error);
    return NextResponse.json({ error: "Failed to submit your response." }, { status: 500 });
  }
}
