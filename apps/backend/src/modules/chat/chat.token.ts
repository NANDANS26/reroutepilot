import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "../../shared/appError";

export interface ScopedChatTokenPayload {
  v: 1;
  conversationId: string;
  brandId: string;
  customerId: string;
  mode: "customer" | "demo" | "sandbox";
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

function signPayload(encodedPayload: string, secret: string): string {
  return toBase64Url(createHmac("sha256", secret).update(encodedPayload).digest());
}

/**
 * Issues an HMAC-SHA256 scoped access token bound to a single (conversationId, brandId, customerId).
 */
export function issueChatAccessToken(
  params: {
    conversationId: string;
    brandId: string;
    customerId: string;
    mode: "customer" | "demo" | "sandbox";
    ttlSeconds?: number;
    now?: Date;
  },
  secret: string
): string {
  if (!secret || secret.length < 16) {
    throw new AppError(
      "Customer chat token service is not configured.",
      503,
      "CHAT_TOKEN_UNCONFIGURED"
    );
  }

  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const ttl = params.ttlSeconds ?? 86_400;
  const payload: ScopedChatTokenPayload = {
    v: 1,
    conversationId: params.conversationId,
    brandId: params.brandId,
    customerId: params.customerId,
    mode: params.mode,
    exp: nowSec + ttl,
  };

  const encoded = toBase64Url(JSON.stringify(payload));
  const signature = signPayload(encoded, secret);
  return `${encoded}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 scoped chat token using timing-safe signature comparison.
 */
export function verifyChatAccessToken(
  token: string,
  secret: string,
  now: Date = new Date()
): ScopedChatTokenPayload {
  if (!secret || secret.length < 16) {
    throw new AppError(
      "Customer chat token service is not configured.",
      503,
      "CHAT_TOKEN_UNCONFIGURED"
    );
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AppError("Invalid conversation access token.", 401, "INVALID_CHAT_TOKEN");
  }

  const [encodedPayload, suppliedSignature] = parts;
  const expectedSignature = signPayload(encodedPayload, secret);

  const suppliedBuf = Buffer.from(suppliedSignature);
  const expectedBuf = Buffer.from(expectedSignature);
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    throw new AppError("Invalid conversation access token.", 401, "INVALID_CHAT_TOKEN");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(encodedPayload));
  } catch {
    throw new AppError("Malformed conversation access token.", 401, "INVALID_CHAT_TOKEN");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as ScopedChatTokenPayload).v !== 1 ||
    typeof (parsed as ScopedChatTokenPayload).conversationId !== "string" ||
    typeof (parsed as ScopedChatTokenPayload).brandId !== "string" ||
    typeof (parsed as ScopedChatTokenPayload).customerId !== "string" ||
    ((parsed as ScopedChatTokenPayload).mode !== "customer" &&
      (parsed as ScopedChatTokenPayload).mode !== "demo" &&
      (parsed as ScopedChatTokenPayload).mode !== "sandbox") ||
    typeof (parsed as ScopedChatTokenPayload).exp !== "number"
  ) {
    throw new AppError("Malformed conversation access token.", 401, "INVALID_CHAT_TOKEN");
  }

  const payload = parsed as ScopedChatTokenPayload;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (payload.exp <= nowSec) {
    throw new AppError("Conversation access token has expired.", 401, "CHAT_TOKEN_EXPIRED");
  }

  return payload;
}
