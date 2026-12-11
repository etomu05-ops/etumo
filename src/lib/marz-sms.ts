interface MarzSmsResponse {
  success?: boolean;
  data?: {
    successful?: number;
    failed?: number;
    results?: Array<{ recipient?: string; status?: string }>;
  };
}

export class MarzSmsError extends Error {}
export class MarzSmsConfigurationError extends Error {}

export async function sendMarzSms(recipient: string, message: string): Promise<void> {
  const apiKey = process.env.MARZSMS_API_KEY;
  const apiSecret = process.env.MARZSMS_API_SECRET;
  const apiBase = process.env.MARZSMS_API_BASE || "https://sms.wearemarz.com/api/v1";
  if (!apiKey || !apiSecret) {
    throw new MarzSmsConfigurationError("MARZSMS_API_KEY and MARZSMS_API_SECRET must be configured.");
  }

  let endpoint: URL;
  try {
    const base = new URL(apiBase);
    if (base.protocol !== "https:" || base.username || base.password) {
      throw new Error("Invalid MarzSMS API base URL.");
    }
    endpoint = new URL("sms/send", base.href.endsWith("/") ? base : `${base.href}/`);
  } catch {
    throw new MarzSmsConfigurationError("MARZSMS_API_BASE must be a valid HTTPS URL.");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ recipient, message }),
    signal: AbortSignal.timeout(10_000),
  });

  let result: MarzSmsResponse;
  try {
    result = await response.json() as MarzSmsResponse;
  } catch {
    throw new MarzSmsError("MarzSMS returned an invalid response.");
  }

  const sentRecipient = result.data?.results?.find((item) => item.recipient === recipient);
  if (
    !response.ok ||
    result.success !== true ||
    result.data?.successful !== 1 ||
    result.data?.failed !== 0 ||
    sentRecipient?.status !== "sent"
  ) {
    throw new MarzSmsError("MarzSMS did not confirm delivery of the verification message.");
  }
}
