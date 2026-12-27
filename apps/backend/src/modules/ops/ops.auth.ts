import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "../../shared/appError";

export interface OpsOperatorRecord {
  operatorId: string;
  displayName: string;
  /**
   * Server-assigned brand scope. Never supplied by the client.
   */
  allowedBrandIds: string[];
  /**
   * Development-only credential for local/test verification.
   */
  devAccessCode?: string;
}

export interface OpsSessionPayload {
  v: 1;
  operatorId: string;
  displayName: string;
  /**
   * Authoritative brand scope bound at token issuance from server-side operator configuration.
   * ["*"] allows all brands; otherwise a strict list of permitted brand IDs.
   */
  allowedBrandIds: string[];
  isDevSession: boolean;
  exp: number;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8");
}

function signPayload(encoded: string, secret: string): string {
  return toBase64Url(createHmac("sha256", secret).update(encoded).digest());
}

export function issueOpsSessionToken(
  params: {
    operatorId: string;
    displayName: string;
    allowedBrandIds: string[];
    isDevSession: boolean;
    ttlSeconds?: number;
    now?: Date;
  },
  secret: string
): string {
  if (!secret || secret.length < 16) {
    throw new AppError("Operations authentication is not configured.", 503, "OPS_AUTH_UNCONFIGURED");
  }

  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const payload: OpsSessionPayload = {
    v: 1,
    operatorId: params.operatorId,
    displayName: params.displayName,
    allowedBrandIds: params.allowedBrandIds,
    isDevSession: params.isDevSession,
    exp: nowSec + (params.ttlSeconds ?? 28_800),
  };

  const encoded = toBase64Url(JSON.stringify(payload));
  const signature = signPayload(encoded, secret);
  return `${encoded}.${signature}`;
}

export function verifyOpsSessionToken(
  token: string,
  secret: string,
  now: Date = new Date()
): OpsSessionPayload {
  if (!secret || secret.length < 16) {
    throw new AppError("Operations authentication is not configured.", 503, "OPS_AUTH_UNCONFIGURED");
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AppError("Invalid operations session token.", 401, "INVALID_OPS_TOKEN");
  }

  const [encoded, suppliedSig] = parts;
  const expectedSig = signPayload(encoded, secret);
  const suppliedBuf = Buffer.from(suppliedSig);
  const expectedBuf = Buffer.from(expectedSig);

  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    throw new AppError("Invalid operations session token.", 401, "INVALID_OPS_TOKEN");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(encoded));
  } catch {
    throw new AppError("Malformed operations session token.", 401, "INVALID_OPS_TOKEN");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as OpsSessionPayload).v !== 1 ||
    typeof (parsed as OpsSessionPayload).operatorId !== "string" ||
    typeof (parsed as OpsSessionPayload).displayName !== "string" ||
    !Array.isArray((parsed as OpsSessionPayload).allowedBrandIds) ||
    typeof (parsed as OpsSessionPayload).exp !== "number"
  ) {
    throw new AppError("Malformed operations session token.", 401, "INVALID_OPS_TOKEN");
  }

  const payload = parsed as OpsSessionPayload;
  if (
    !payload.operatorId.trim() ||
    payload.allowedBrandIds.some((id) => typeof id !== "string" || !id.trim())
  ) {
    throw new AppError("Malformed operations session token.", 401, "INVALID_OPS_TOKEN");
  }

  const nowSec = Math.floor(now.getTime() / 1000);
  if (payload.exp <= nowSec) {
    throw new AppError("Operations session has expired. Please sign in again.", 401, "OPS_TOKEN_EXPIRED");
  }

  return payload;
}

export function verifyAccessCodeConstantTime(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Resolves the effective brand filter from the operator's authorized scope and optional requested brandId.
 * Rejects any cross-tenant request outside `allowedBrandIds`.
 */
export function resolveAuthorizedBrandScope(
  allowedBrandIds: string[],
  requestedBrandId?: string
): string[] | null {
  const hasWildcard = allowedBrandIds.includes("*");
  const trimmed = requestedBrandId?.trim();

  if (trimmed) {
    if (!hasWildcard && !allowedBrandIds.includes(trimmed)) {
      throw new AppError(
        "You are not authorized to access records for this brand.",
        403,
        "BRAND_ACCESS_DENIED"
      );
    }
    return [trimmed];
  }

  if (hasWildcard) {
    return null; // All brands permitted
  }

  if (allowedBrandIds.length === 0) {
    throw new AppError("No brand scope assigned to this operator.", 403, "BRAND_ACCESS_DENIED");
  }

  return allowedBrandIds;
}
