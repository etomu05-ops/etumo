import { NextResponse } from "next/server";
import { getCreditBalance } from "@/lib/credits";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export async function GET(req: Request) {
  const userId = await getAuthenticatedUserId(req);
  if (!userId) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  try {
    const [balances, account] = await Promise.all([
      getCreditBalance(userId),
      getAdminDb().collection("users").doc(userId).get(),
    ]);
    return NextResponse.json({
      ...balances,
      phoneVerified: account.data()?.phoneVerified === true,
    }, { status: 200 });
  } catch (error) {
    console.error("Failed to load the credit balance:", error);
    return NextResponse.json({ error: "Unable to load the credit balance." }, { status: 500 });
  }
}
