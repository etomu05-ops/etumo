import { getAdminAuth } from "@/lib/firebase-admin";

export async function getAuthenticatedUserId(request: Request): Promise<string | null> {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return null;
  }

  try {
    const token = await getAdminAuth().verifyIdToken(match[1]);
    return token.uid;
  } catch {
    return null;
  }
}
