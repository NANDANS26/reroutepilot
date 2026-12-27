import { randomUUID } from "node:crypto";
import { logger } from "../../config/logger";
import { buildTmsAuthHeaders, deriveTenantBucketId, type TmsTenantCredentials } from "./tms.auth";
import {
  mapHttpStatusToTmsError,
  TmsError,
  TmsNetworkError,
  TmsTimeoutError,
  TmsValidationError,
} from "./tms.errors";
import { fetchAllPages, parseNdrPagePayload, type PaginationOptions } from "./tms.pagination";
import {
  defaultSleep,
  InMemoryTmsRateLimiter,
  type TmsRateLimiterInterface,
} from "./tms.rateLimiter";
import { TmsRetryPolicy } from "./tms.retry";
import type {
  TmsAddressPayload,
  TmsConfig,
  TmsNdrPageResponse,
  TmsNdrRecord,
  TmsNdrStatusFilter,
  TmsPaginationResult,
  TmsPaymentModePayload,
  TmsPincodeResponse,
  TmsReattemptPayload,
  TmsRequestOptions,
  TmsRtoPayload,
  TmsShipmentResponse,
  TmsWriteResponse,
} from "./tms.types";

export interface TmsClientDependencies {
  fetchImpl?: typeof fetch;
  rateLimiter?: TmsRateLimiterInterface;
  retryPolicy?: TmsRetryPolicy;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RATE_LIMIT_PER_MIN = 30;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_RETRY_MAX_DELAY_MS = 10_000;
const DEFAULT_PER_PAGE = 50;

export class TmsClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly defaultPerPage: number;
  private readonly defaultMaxPages: number;
  private readonly fetchImpl: typeof fetch;
  private readonly rateLimiter: TmsRateLimiterInterface;
  private readonly retryPolicy: TmsRetryPolicy;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(config: TmsConfig, deps: TmsClientDependencies = {}) {
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultPerPage = config.defaultPerPage ?? DEFAULT_PER_PAGE;
    this.defaultMaxPages = config.maxPages ?? 100;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.rateLimiter =
      deps.rateLimiter ??
      new InMemoryTmsRateLimiter({
        requestsPerMinute: config.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT_PER_MIN,
      });
    this.retryPolicy =
      deps.retryPolicy ??
      new TmsRetryPolicy({
        maxAttempts: config.maxRetries ?? DEFAULT_MAX_RETRIES,
        baseDelayMs: config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
        maxDelayMs: config.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
      });
    this.sleep = deps.sleep ?? defaultSleep;
  }

  private async requestJson<T>(
    credentials: TmsTenantCredentials,
    method: "GET" | "POST",
    path: string,
    operationName: string,
    body?: Record<string, unknown>,
    options: TmsRequestOptions = {}
  ): Promise<{ statusCode: number; data: T; correlationId: string }> {
    const isWrite = method !== "GET";
    const correlationId = options.correlationId ?? randomUUID();
    const bucketKey = deriveTenantBucketId(credentials.apiKey);
    const retryOnAmbiguousFailure = options.retryOnAmbiguousFailure ?? !isWrite;
    const headers = buildTmsAuthHeaders(credentials, {
      correlationId,
      idempotencyKey: options.idempotencyKey,
      hasBody: body !== undefined,
    });
    const url = `${this.baseUrl}${path}`;

    let lastError: unknown;

    for (let attempt = 1; attempt <= this.retryPolicy.maxAttempts; attempt += 1) {
      const startedAt = Date.now();
      let statusCode: number | undefined;

      try {
        await this.rateLimiter.acquire(bucketKey, options.signal);

        const timeoutController = new AbortController();
        const timeoutTimer = setTimeout(() => {
          timeoutController.abort(new Error(`TMS timeout after ${this.timeoutMs}ms`));
        }, this.timeoutMs);

        const onExternalAbort = () => {
          timeoutController.abort(options.signal?.reason ?? new Error("Request aborted."));
        };
        options.signal?.addEventListener("abort", onExternalAbort, { once: true });

        let response: Response;
        try {
          response = await this.fetchImpl(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: timeoutController.signal,
          });
        } catch (fetchErr) {
          const isTimeout = timeoutController.signal.aborted && !options.signal?.aborted;
          if (isTimeout) {
            throw new TmsTimeoutError(`TMS request timed out after ${this.timeoutMs}ms.`, {
              correlationId,
              outcomeUnknown: isWrite,
            });
          }
          if (options.signal?.aborted) {
            throw fetchErr;
          }
          const detail = fetchErr instanceof Error ? fetchErr.message : "Network failure";
          throw new TmsNetworkError(`Network error calling TMS: ${detail}`, {
            correlationId,
            outcomeUnknown: isWrite,
          });
        } finally {
          clearTimeout(timeoutTimer);
          options.signal?.removeEventListener("abort", onExternalAbort);
        }

        statusCode = response.status;
        const rawText = await response.text();
        let parsedBody: unknown = {};
        if (rawText.length > 0) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            if (response.ok) {
              throw new TmsValidationError("TMS returned invalid JSON response.", {
                statusCode: response.status,
                correlationId,
              });
            }
            parsedBody = { message: `HTTP ${response.status} non-JSON response` };
          }
        }

        if (!response.ok) {
          const mapped = mapHttpStatusToTmsError(response.status, parsedBody, {
            correlationId,
            retryAfterHeader: response.headers.get("retry-after"),
            isWrite,
          });
          if (mapped.code === "TMS_RATE_LIMITED" && mapped.retryAfterMs !== undefined) {
            this.rateLimiter.applyCooldown(bucketKey, mapped.retryAfterMs);
          }
          throw mapped;
        }

        logger.info(
          {
            correlationId,
            operation: operationName,
            tenantKeyId: credentials.tenantKeyId,
            statusCode,
            attempt,
            durationMs: Date.now() - startedAt,
            retryDecision: "none",
            finalState: "succeeded",
          },
          "tms_request"
        );

        return {
          statusCode,
          data: parsedBody as T,
          correlationId,
        };
      } catch (error) {
        lastError = error;
        const decision = this.retryPolicy.evaluate(error, attempt, {
          isWrite,
          retryOnAmbiguousFailure,
        });

        logger.warn(
          {
            correlationId,
            operation: operationName,
            tenantKeyId: credentials.tenantKeyId,
            statusCode: statusCode ?? (error instanceof TmsError ? error.statusCode : undefined),
            attempt,
            durationMs: Date.now() - startedAt,
            retryDecision: decision.shouldRetry ? `retry_in_${decision.delayMs}ms` : decision.reason,
            finalState: decision.shouldRetry ? "retrying" : "failed",
          },
          "tms_request_error"
        );

        if (!decision.shouldRetry) {
          throw error;
        }

        await this.sleep(decision.delayMs, options.signal);
      }
    }

    throw lastError;
  }

  /**
   * GET /v1/ndr?status=open|closed&page=<n>&per_page=50&awb=<optional>
   */
  async listNdrs(
    credentials: TmsTenantCredentials,
    params: {
      status?: TmsNdrStatusFilter;
      page?: number;
      perPage?: number;
      awb?: string;
    } = {},
    options: TmsRequestOptions = {}
  ): Promise<TmsNdrPageResponse> {
    const page = params.page ?? 1;
    const perPage = params.perPage ?? this.defaultPerPage;
    const query = new URLSearchParams();
    if (params.status) {
      query.set("status", params.status);
    }
    query.set("page", String(page));
    query.set("per_page", String(perPage));
    if (params.awb) {
      query.set("awb", params.awb);
    }

    const result = await this.requestJson<unknown>(
      credentials,
      "GET",
      `/v1/ndr?${query.toString()}`,
      "list_ndrs",
      undefined,
      options
    );

    return parseNdrPagePayload(result.data, page, perPage);
  }

  async listAllNdrs(
    credentials: TmsTenantCredentials,
    params: {
      status?: TmsNdrStatusFilter;
      awb?: string;
    } & PaginationOptions = {},
    options: TmsRequestOptions = {}
  ): Promise<TmsPaginationResult<TmsNdrRecord>> {
    return fetchAllPages(
      async (page, perPage) => {
        const res = await this.listNdrs(
          credentials,
          { status: params.status, awb: params.awb, page, perPage },
          options
        );
        return { items: res.items, nextPage: res.nextPage };
      },
      {
        startPage: params.startPage ?? 1,
        perPage: params.perPage ?? this.defaultPerPage,
        maxPages: params.maxPages ?? this.defaultMaxPages,
      }
    );
  }

  /**
   * GET /v1/shipments/{awb}
   */
  async getShipment(
    credentials: TmsTenantCredentials,
    awb: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsShipmentResponse> {
    const result = await this.requestJson<TmsShipmentResponse>(
      credentials,
      "GET",
      `/v1/shipments/${encodeURIComponent(awb)}`,
      "get_shipment",
      undefined,
      options
    );
    return result.data;
  }

  /**
   * GET /v1/pincodes/{pincode}
   */
  async checkPincode(
    credentials: TmsTenantCredentials,
    pincode: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsPincodeResponse> {
    const result = await this.requestJson<TmsPincodeResponse>(
      credentials,
      "GET",
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
      "check_pincode",
      undefined,
      options
    );
    return result.data;
  }

  /**
   * POST /v1/shipments/{awb}/reattempt
   */
  async scheduleReattempt(
    credentials: TmsTenantCredentials,
    awb: string,
    payload: TmsReattemptPayload,
    idempotencyKey: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      "schedule_reattempt",
      {
        date: payload.date,
        slot: payload.slot,
        ...(payload.note ? { note: payload.note } : {}),
      },
      { ...options, idempotencyKey }
    );
    return { ...result, idempotencyKey };
  }

  /**
   * POST /v1/shipments/{awb}/address
   */
  async updateAddress(
    credentials: TmsTenantCredentials,
    awb: string,
    payload: TmsAddressPayload,
    idempotencyKey: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      "update_address",
      {
        line1: payload.line1,
        landmark: payload.landmark,
        city: payload.city,
        pincode: payload.pincode,
      },
      { ...options, idempotencyKey }
    );
    return { ...result, idempotencyKey };
  }

  /**
   * POST /v1/shipments/{awb}/payment-mode
   */
  async switchPaymentMode(
    credentials: TmsTenantCredentials,
    awb: string,
    payload: TmsPaymentModePayload,
    idempotencyKey: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      "switch_payment_mode",
      { mode: payload.mode },
      { ...options, idempotencyKey }
    );
    return { ...result, idempotencyKey };
  }

  /**
   * POST /v1/shipments/{awb}/rto
   */
  async confirmRto(
    credentials: TmsTenantCredentials,
    awb: string,
    payload: TmsRtoPayload,
    idempotencyKey: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      "confirm_rto",
      { reason: payload.reason },
      { ...options, idempotencyKey }
    );
    return { ...result, idempotencyKey };
  }

  /**
   * POST /v1/shipments/{awb}/opt-out
   */
  async optOut(
    credentials: TmsTenantCredentials,
    awb: string,
    idempotencyKey: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      "opt_out",
      {},
      { ...options, idempotencyKey }
    );
    return { ...result, idempotencyKey };
  }

  /**
   * POST /v1/webhooks
   */
  async registerWebhook(
    credentials: TmsTenantCredentials,
    url: string,
    options: TmsRequestOptions = {}
  ): Promise<TmsWriteResponse> {
    const result = await this.requestJson<Record<string, unknown>>(
      credentials,
      "POST",
      "/v1/webhooks",
      "register_webhook",
      { url },
      options
    );
    return result;
  }
}
