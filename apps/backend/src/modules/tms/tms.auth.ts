import { createHash } from "node:crypto";
import { TmsAuthenticationError } from "./tms.errors";

export interface TmsTenantCredentials {
  tenantKeyId: string;
  apiKey: string;
}

/**
 * Produces a non-reversible short fingerprint of a tenant API key for safe
 * internal rate-limiter bucketing and diagnostics. Never returns or logs the key.
 */
export function deriveTenantBucketId(apiKey: string): string {
  return `key_${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;
}

export function validateCredentials(credentials: TmsTenantCredentials): void {
  if (!credentials.tenantKeyId || credentials.tenantKeyId.trim().length === 0) {
    throw new TmsAuthenticationError("TMS tenantKeyId is required.");
  }
  if (!credentials.apiKey || credentials.apiKey.trim().length === 0) {
    throw new TmsAuthenticationError("TMS API key is required.");
  }
}

export function buildTmsAuthHeaders(
  credentials: TmsTenantCredentials,
  options: { correlationId?: string; idempotencyKey?: string; hasBody?: boolean } = {}
): Record<string, string> {
  validateCredentials(credentials);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${credentials.apiKey}`,
    Accept: "application/json",
  };

  if (options.hasBody) {
    headers["Content-Type"] = "application/json";
  }
  if (options.correlationId) {
    headers["X-Request-Id"] = options.correlationId;
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  return headers;
}
