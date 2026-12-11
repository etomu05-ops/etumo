import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { CURRENT_TERMS_VERSION } from "@/lib/terms";

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const account = await getAdminDb().collection("users").doc(userId).get();
    const accountData = account.data();
    return NextResponse.json({
      accepted:
        accountData?.acceptedTermsVersion === CURRENT_TERMS_VERSION &&
        accountData.acceptedTermsAt !== undefined &&
        accountData.acceptedTermsAt !== null,
      termsVersion: CURRENT_TERMS_VERSION,
    });
  } catch (error) {
    console.error("Terms consent lookup failed:", error);
    return NextResponse.json({ error: "Unable to check terms acceptance." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const userRef = getAdminDb().collection("users").doc(userId);
    await getAdminDb().runTransaction(async (transaction) => {
      const account = await transaction.get(userRef);
      const accountData = account.data();
      if (
        accountData?.acceptedTermsVersion === CURRENT_TERMS_VERSION &&
        accountData.acceptedTermsAt !== undefined &&
        accountData.acceptedTermsAt !== null
      ) {
        return;
      }
      transaction.set(
        userRef,
        {
          acceptedTermsAt: FieldValue.serverTimestamp(),
          acceptedTermsVersion: CURRENT_TERMS_VERSION,
        },
        { merge: true }
      );
    });

    return NextResponse.json({ accepted: true, termsVersion: CURRENT_TERMS_VERSION });
  } catch (error) {
    console.error("Terms consent update failed:", error);
    return NextResponse.json({ error: "Unable to save terms acceptance." }, { status: 500 });
  }
}
