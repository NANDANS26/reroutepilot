import { createHmac } from "node:crypto";

const MIN_SECRET_LENGTH = 16;

/**
 * Normalizes a phone string to digits only for deterministic HMAC input.
 * Does NOT log or return the raw number.
 */
export function normalizePhone(rawPhone: string): string {
  return rawPhone.replace(/\D/g, "");
}

/**
 * Computes a keyed HMAC-SHA256 digest for deterministic phone lookup and
 * opt-out matching without storing plaintext phone numbers in indexes/logs.
 *
 * Never uses plain SHA-256 and never falls back to a hardcoded secret.
 */
export function computePhoneHash(rawPhone: string, secret: string): string {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `PHONE_HASH_SECRET must be configured with at least ${MIN_SECRET_LENGTH} characters.`
    );
  }

  const normalized = normalizePhone(rawPhone);
  if (normalized.length === 0) {
    throw new Error("Phone number must contain at least one digit.");
  }

  return createHmac("sha256", secret).update(normalized).digest("hex");
}
