import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

    const configuredAdminEmail = process.env.ADMIN_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL;
    if (!configuredAdminEmail) {
      return NextResponse.json({ error: "The admin dashboard is not configured." }, { status: 503 });
    }

    const userRecord = await getAdminAuth().getUser(userId);
    if (
      !userRecord.emailVerified ||
      userRecord.email?.trim().toLowerCase() !== configuredAdminEmail.trim().toLowerCase()
    ) {
      return NextResponse.json({ error: "You do not have access to the admin dashboard." }, { status: 403 });
    }

    const db = getAdminDb();
    const [usersSnapshot, projectsSnapshot, paymentsSnapshot] = await Promise.all([
      db.collection("users").get(),
      db.collection("projects").get(),
      db.collection("payments").get(),
    ]);

    let verifiedUsers = 0;
    usersSnapshot.forEach((user) => {
      if (user.data().phoneVerified === true) verifiedUsers += 1;
    });

    let premiumProjects = 0;
    projectsSnapshot.forEach((project) => {
      if (project.data().isPremium === true) premiumProjects += 1;
    });

    const totalRevenue = paymentsSnapshot.docs.reduce((total, payment) => {
      const data = payment.data();
      return data.provider === "marzpay" && data.status === "successful" &&
        typeof data.amountUgx === "number" && Number.isSafeInteger(data.amountUgx) && data.amountUgx >= 0
        ? total + data.amountUgx
        : total;
    }, 0);

    return NextResponse.json({
      stats: {
        totalUsers: usersSnapshot.size,
        verifiedUsers,
        totalProjects: projectsSnapshot.size,
        premiumProjects,
        totalRevenue,
        smsSpent: Math.floor(verifiedUsers * 1.2 * 25),
      },
    });
  } catch (error) {
    console.error("Admin dashboard summary failed:", error);
    return NextResponse.json({ error: "Unable to load admin dashboard metrics." }, { status: 500 });
  }
}
