import { NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { MarzPayError } from "@/lib/marzpay";
import { reconcileMarzPayPayment } from "@/lib/marzpay-payments";

export async function GET(req: Request) {
  const userId = await getAuthenticatedUserId(req);
  if (!userId) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const reference = new URL(req.url).searchParams.get("reference");
  if (!reference || !/^[0-9a-f-]{36}$/i.test(reference)) {
    return NextResponse.json({ error: "A valid payment reference is required." }, { status: 400 });
  }

  try {
    const status = await reconcileMarzPayPayment({ reference, userId });
    const clientStatus = status === "successful"
      ? "Success"
      : status === "failed" || status === "cancelled"
        ? "Failed"
        : "Pending";
    return NextResponse.json({ success: true, status: clientStatus }, { status: 200 });
  } catch (error) {
    if (error instanceof MarzPayError && error.message === "Payment reference was not found.") {
      return NextResponse.json({ error: "Payment reference was not found." }, { status: 404 });
    }
    console.error("MarzPay payment status check failed:", error);
    return NextResponse.json({ error: "Unable to check payment status right now." }, { status: 502 });
  }
}
