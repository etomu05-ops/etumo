import { createHmac } from "crypto";

export function normalizeUgandanPhoneNumber(phone: string): string | null {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0")) {
    digits = `256${digits.slice(1)}`;
  } else if (digits.length === 9 && /^[37]/.test(digits)) {
    digits = `256${digits}`;
  }
  return /^256[37]\d{8}$/.test(digits) ? `+${digits}` : null;
}

function getOtpSecret(): string {
  const secret = process.env.OTP_SECRET;
  if (!secret) throw new Error("OTP_SECRET must be configured for phone verification.");
  return secret;
}

export function hashOtp(userId: string, code: string): string {
  return createHmac("sha256", getOtpSecret()).update(`${userId}:${code}`).digest("hex");
}

export function getPhoneClaimDocumentId(phoneNumber: string): string {
  return createHmac("sha256", getOtpSecret()).update(`phone-claim:${phoneNumber}`).digest("hex");
}

export function getRateLimitDocumentId(scope: string, value: string): string {
  return createHmac("sha256", getOtpSecret()).update(`otp-rate:${scope}:${value}`).digest("hex");
}
