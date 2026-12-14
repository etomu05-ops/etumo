interface MarzSmsResponse {
  success?: boolean;
  message?: string;
  error?: string;
  data?: {
    successful?: number;
    failed?: number;
    results?: Array<{ recipient?: string; status?: string }>;
  };
}

export class MarzSmsError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly providerCode: string | null = null,
    public readonly providerMessage: string | null = null,
  ) {
    super(message);
    this.name = "MarzSmsError";
  }
}
export class MarzSmsConfigurationError extends Error {}

function redactProviderMessage(value: unknown, secrets: string[]): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  let message = value.slice(0, 300);
  for (const secret of secrets) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message;
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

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
    throw new MarzSmsError("MarzSMS returned an invalid response.", response.status);
  }

  const successfulResult = result.data?.results?.some((item) =>
    item.status === "sent" &&
    typeof item.recipient === "string" &&
    digitsOnly(item.recipient) === digitsOnly(recipient)
  ) === true;
  const successCountConfirmed =
    result.data?.successful === 1 && result.data?.failed === 0;
  const hasExplicitFailure =
    result.success === false ||
    (typeof result.data?.failed === "number" && result.data.failed > 0);
  const providerConfirmedSuccess =
    result.success === true || successCountConfirmed || successfulResult;

  if (!response.ok || hasExplicitFailure || !providerConfirmedSuccess) {
    throw new MarzSmsError(
      "MarzSMS rejected or did not confirm the single-recipient SMS.",
      response.status,
      typeof result.error === "string" ? result.error.slice(0, 80) : null,
      redactProviderMessage(result.message, [recipient, message]),
    );
  }
}
