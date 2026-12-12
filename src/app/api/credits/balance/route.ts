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
    const [balances, account, successfulPayments] = await Promise.all([
      getCreditBalance(userId),
      getAdminDb().collection("users").doc(userId).get(),
      getAdminDb().collection("payments")
        .where("userId", "==", userId)
        .get(),
    ]);
    const latestPayment = successfulPayments.docs
      .filter((payment) =>
        payment.data().status === "successful" &&
        typeof payment.data().packageId === "string"
      )
      .sort((left, right) => {
        const leftMillis = left.data().updatedAt?.toMillis?.() || left.data().createdAt?.toMillis?.() || 0;
        const rightMillis = right.data().updatedAt?.toMillis?.() || right.data().createdAt?.toMillis?.() || 0;
        return rightMillis - leftMillis;
      })[0];
    return NextResponse.json({
      ...balances,
      phoneVerified: account.data()?.phoneVerified === true,
      currentPackageId: latestPayment?.data()?.packageId || null,
    }, { status: 200 });
  } catch (error) {
    console.error("Failed to load the credit balance:", error);
    return NextResponse.json({ error: "Unable to load the credit balance." }, { status: 500 });
  }
}
