const SENSITIVE_META_KEYS = new Set([
  "phone",
  "customer_phone",
  "customerphone",
  "phone_number",
  "mobile",
  "email",
  "address",
  "addressline1",
  "address_line1",
  "line1",
  "line2",
  "landmark",
  "apikey",
  "api_key",
  "tms_api_key",
  "gemini_api_key",
  "token",
  "secret",
  "password",
  "authorization",
  "rawmessage",
  "raw_message",
  "content",
]);

/**
 * Redacts phone numbers, email addresses, bearer tokens, and API key patterns
 * from arbitrary text before logging or LLM context construction.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[PHONE_REDACTED]")
    .replace(/\b\d{10,12}\b/g, "[NUMBER_REDACTED]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL_REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/\b(AIza[0-9A-Za-z_-]{16,}|sk_[A-Za-z0-9_-]{12,})\b/g, "[KEY_REDACTED]")
    .replace(
      /(api[_-]?key|x-goog-api-key|token|secret|password)\s*[:=]\s*["']?[^\s"',}]+/gi,
      "$1=[REDACTED]"
    );
}

/**
 * Recursively sanitizes metadata objects before persisting to ShipmentTimeline
 * or emitting to structured logs, preventing accidental PII or secret retention.
 */
export function sanitizeMetadata(
  value: unknown,
  depth = 0
): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 4) {
    return undefined;
  }

  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, rawVal] of Object.entries(input)) {
    const normalizedKey = key.toLowerCase();
    if (SENSITIVE_META_KEYS.has(normalizedKey)) {
      out[key] = "[REDACTED]";
      continue;
    }

    if (typeof rawVal === "string") {
      out[key] = redactSensitiveText(rawVal);
    } else if (typeof rawVal === "number" || typeof rawVal === "boolean" || rawVal === null) {
      out[key] = rawVal;
    } else if (Array.isArray(rawVal)) {
      out[key] = rawVal.map((item) =>
        typeof item === "string"
          ? redactSensitiveText(item)
          : item && typeof item === "object"
            ? sanitizeMetadata(item, depth + 1) ?? "[OBJECT]"
            : item
      );
    } else if (typeof rawVal === "object") {
      out[key] = sanitizeMetadata(rawVal, depth + 1) ?? "[REDACTED]";
    }
  }

  return out;
}
