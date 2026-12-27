import { AppError } from "../../shared/appError";

export interface TmsErrorDetails {
  statusCode?: number;
  remoteCode?: string;
  correlationId?: string;
  retryable?: boolean;
  retryAfterMs?: number;
  /**
   * True when a write request may have reached the TMS before failing
   * (e.g. timeout or connection reset after transmit).
   */
  outcomeUnknown?: boolean;
}

export function sanitizeTmsMessage(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/(api[_-]?key|token|secret)\s*[:=]\s*["']?[^\s"',}]+/gi, "$1=[REDACTED]");
}

export class TmsError extends AppError {
  public readonly remoteCode?: string;
  public readonly correlationId?: string;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly outcomeUnknown: boolean;

  constructor(message: string, code: string, details: TmsErrorDetails = {}) {
    super(sanitizeTmsMessage(message), details.statusCode ?? 502, code, true);
    this.name = this.constructor.name;
    this.remoteCode = details.remoteCode;
    this.correlationId = details.correlationId;
    this.retryable = details.retryable ?? false;
    this.retryAfterMs = details.retryAfterMs;
    this.outcomeUnknown = details.outcomeUnknown ?? false;
  }
}

export class TmsAuthenticationError extends TmsError {
  constructor(message = "TMS authentication failed.", details: TmsErrorDetails = {}) {
    super(message, "TMS_AUTHENTICATION_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 401,
      retryable: false,
      outcomeUnknown: false,
    });
  }
}

export class TmsAuthorizationError extends TmsError {
  constructor(message = "TMS authorization denied.", details: TmsErrorDetails = {}) {
    super(message, "TMS_AUTHORIZATION_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 403,
      retryable: false,
      outcomeUnknown: false,
    });
  }
}

export class TmsValidationError extends TmsError {
  constructor(message = "TMS rejected the request payload.", details: TmsErrorDetails = {}) {
    super(message, "TMS_VALIDATION_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 400,
      retryable: false,
      outcomeUnknown: false,
    });
  }
}

export class TmsNotFoundError extends TmsError {
  constructor(message = "TMS resource was not found.", details: TmsErrorDetails = {}) {
    super(message, "TMS_NOT_FOUND", {
      ...details,
      statusCode: details.statusCode ?? 404,
      retryable: false,
      outcomeUnknown: false,
    });
  }
}

export class TmsRateLimitError extends TmsError {
  constructor(message = "TMS rate limit exceeded.", details: TmsErrorDetails = {}) {
    super(message, "TMS_RATE_LIMITED", {
      ...details,
      statusCode: 429,
      retryable: true,
      outcomeUnknown: false,
    });
  }
}

export class TmsNetworkError extends TmsError {
  constructor(message = "Network error communicating with TMS.", details: TmsErrorDetails = {}) {
    super(message, "TMS_NETWORK_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 503,
      retryable: true,
    });
  }
}

export class TmsTimeoutError extends TmsError {
  constructor(message = "TMS request timed out.", details: TmsErrorDetails = {}) {
    super(message, "TMS_TIMEOUT", {
      ...details,
      statusCode: details.statusCode ?? 504,
      retryable: true,
    });
  }
}

export class TmsServerError extends TmsError {
  constructor(message = "TMS returned a server error.", details: TmsErrorDetails = {}) {
    super(message, "TMS_SERVER_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 502,
      retryable: true,
    });
  }
}

export class UnknownTmsError extends TmsError {
  constructor(message = "Unexpected TMS integration error.", details: TmsErrorDetails = {}) {
    super(message, "TMS_UNKNOWN_ERROR", {
      ...details,
      statusCode: details.statusCode ?? 502,
      retryable: false,
    });
  }
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }

  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }

  const targetDateMs = Date.parse(trimmed);
  if (!Number.isNaN(targetDateMs)) {
    return Math.max(0, targetDateMs - Date.now());
  }

  return undefined;
}

export function extractRemoteError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== "object") {
    return {};
  }

  const record = body as Record<string, unknown>;
  const nestedError = record.error;

  if (nestedError && typeof nestedError === "object") {
    const errObj = nestedError as Record<string, unknown>;
    return {
      code: typeof errObj.code === "string" ? errObj.code : undefined,
      message: typeof errObj.message === "string" ? errObj.message : undefined,
    };
  }

  if (typeof nestedError === "string") {
    return { message: nestedError };
  }

  if (typeof record.message === "string") {
    return { message: record.message };
  }

  return {};
}

export function mapHttpStatusToTmsError(
  status: number,
  body: unknown,
  options: {
    correlationId?: string;
    retryAfterHeader?: string | null;
    isWrite?: boolean;
  } = {}
): TmsError {
  const remote = extractRemoteError(body);
  const message = remote.message ?? `TMS request failed with HTTP ${status}.`;
  const base: TmsErrorDetails = {
    statusCode: status,
    remoteCode: remote.code,
    correlationId: options.correlationId,
  };

  if (status === 401) {
    return new TmsAuthenticationError(message, base);
  }
  if (status === 403) {
    return new TmsAuthorizationError(message, base);
  }
  if (status === 404) {
    return new TmsNotFoundError(message, base);
  }
  if (status === 400 || status === 422) {
    return new TmsValidationError(message, base);
  }
  if (status === 429) {
    return new TmsRateLimitError(message, {
      ...base,
      retryAfterMs: parseRetryAfterMs(options.retryAfterHeader ?? null),
    });
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return new TmsServerError(message, {
      ...base,
      outcomeUnknown: Boolean(options.isWrite && status !== 503),
    });
  }

  return new UnknownTmsError(message, base);
}
