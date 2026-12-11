export class MarzPayError extends Error {}

function getApiBase(): URL {
  const configuredBase = process.env.MARZPAY_API_BASE || "https://wallet.wearemarz.com/api/v1";
  let base: URL;
  try {
    base = new URL(configuredBase);
  } catch {
    throw new MarzPayError("MARZPAY_API_BASE must be a valid HTTPS URL.");
  }
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new MarzPayError("MARZPAY_API_BASE must be a valid HTTPS URL.");
  }
  return base;
}

export function getMarzPayCallbackUrl(): string | null {
  const configuredUrl = process.env.MARZPAY_CALLBACK_URL;
  if (!configuredUrl) return null;
  let callbackUrl: URL;
  try {
    callbackUrl = new URL(configuredUrl);
  } catch {
    throw new MarzPayError("MARZPAY_CALLBACK_URL must be a valid HTTPS URL.");
  }
  if (
    callbackUrl.protocol !== "https:" ||
    callbackUrl.username ||
    callbackUrl.password ||
    !callbackUrl.pathname.endsWith("/api/webhooks/marzpay")
  ) {
    throw new MarzPayError("MARZPAY_CALLBACK_URL must use HTTPS and point to /api/webhooks/marzpay.");
  }
  return callbackUrl.href;
}

export async function marzPayRequest(
  path: string,
  init: { method: "GET" | "POST"; body?: Record<string, unknown> }
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const apiKey = process.env.MARZPAY_API_KEY;
  const apiSecret = process.env.MARZPAY_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new MarzPayError("MARZPAY_API_KEY and MARZPAY_API_SECRET must be configured.");
  }

  const base = getApiBase();
  const baseUrl = base.href.endsWith("/") ? base : new URL(`${base.href}/`);
  const endpoint = new URL(path.replace(/^\/+/, ""), baseUrl);
  const response = await fetch(endpoint, {
    method: init.method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    ...(init.body && { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(15_000),
  });

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Invalid JSON object.");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    throw new MarzPayError("MarzPay returned an invalid response.");
  }

  if (!response.ok) {
    throw new MarzPayError(`MarzPay request failed with HTTP ${response.status}.`);
  }
  return { statusCode: response.status, body };
}
