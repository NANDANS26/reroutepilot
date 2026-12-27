import { describe, expect, it, vi } from "vitest";
import {
  buildTmsAuthHeaders,
  deriveTenantBucketId,
  fetchAllPages,
  generateIdempotencyKey,
  InMemoryTmsRateLimiter,
  mapHttpStatusToTmsError,
  parseRetryAfterMs,
  sanitizeTmsMessage,
  TmsAuthenticationError,
  TmsAuthorizationError,
  TmsClient,
  TmsIdempotencyService,
  TmsNotFoundError,
  TmsRateLimitError,
  TmsReconciliationService,
  TmsRetryPolicy,
  TmsServerError,
  TmsTimeoutError,
  TmsValidationError,
  UnknownTmsError,
  type CreateOperationInput,
  type TmsOperationRecord,
  type TmsOperationStore,
  type TmsTenantCredentials,
} from "../src/modules/tms";

const testCredentials: TmsTenantCredentials = {
  tenantKeyId: "tenant-alpha",
  apiKey: "sk_test_super_secret_key_12345",
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

class InMemoryOperationStore implements TmsOperationStore {
  private readonly byId = new Map<string, TmsOperationRecord>();
  private readonly byKey = new Map<string, string>();
  private seq = 0;

  async findByIdempotencyKey(key: string): Promise<TmsOperationRecord | null> {
    const id = this.byKey.get(key);
    return id ? { ...(this.byId.get(id) as TmsOperationRecord) } : null;
  }

  async getOrCreatePending(
    input: CreateOperationInput
  ): Promise<{ record: TmsOperationRecord; created: boolean }> {
    const existing = await this.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      return { record: existing, created: false };
    }
    this.seq += 1;
    const id = `op-${this.seq}`;
    const record: TmsOperationRecord = {
      id,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      ndrEventId: input.ndrEventId ?? null,
      conversationId: input.conversationId ?? null,
      operationType: input.operationType,
      status: "PENDING",
      idempotencyKey: input.idempotencyKey,
      requestReference: input.requestReference ?? null,
      requestMetadata: input.requestMetadata ?? null,
      responseMetadata: null,
      attemptCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      startedAt: null,
      completedAt: null,
    };
    this.byId.set(id, record);
    this.byKey.set(input.idempotencyKey, id);
    return { record: { ...record }, created: true };
  }

  async claimForExecution(id: string): Promise<TmsOperationRecord | null> {
    const record = this.byId.get(id);
    if (!record || record.status !== "PENDING") {
      return null;
    }
    record.status = "IN_PROGRESS";
    record.attemptCount += 1;
    record.startedAt = new Date();
    return { ...record };
  }

  async markSucceeded(
    id: string,
    responseMetadata: Record<string, unknown> | null
  ): Promise<TmsOperationRecord> {
    const record = this.byId.get(id)!;
    record.status = "SUCCEEDED";
    record.responseMetadata = responseMetadata;
    record.completedAt = new Date();
    record.lastErrorCode = null;
    record.lastErrorMessage = null;
    return { ...record };
  }

  async markFailed(id: string, errorCode: string, errorMessage: string): Promise<TmsOperationRecord> {
    const record = this.byId.get(id)!;
    record.status = "FAILED";
    record.lastErrorCode = errorCode;
    record.lastErrorMessage = errorMessage;
    record.completedAt = new Date();
    return { ...record };
  }

  async markUnknown(id: string, errorCode: string, errorMessage: string): Promise<TmsOperationRecord> {
    const record = this.byId.get(id)!;
    record.status = "UNKNOWN";
    record.lastErrorCode = errorCode;
    record.lastErrorMessage = errorMessage;
    return { ...record };
  }
}

describe("TMS Authentication & Redaction", () => {
  it("builds Authorization Bearer header and correlation/idempotency headers", () => {
    const headers = buildTmsAuthHeaders(testCredentials, {
      correlationId: "corr-123",
      idempotencyKey: "idem-456",
      hasBody: true,
    });
    expect(headers.Authorization).toBe(`Bearer ${testCredentials.apiKey}`);
    expect(headers["X-Request-Id"]).toBe("corr-123");
    expect(headers["Idempotency-Key"]).toBe("idem-456");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("rejects missing API key or tenantKeyId", () => {
    expect(() => buildTmsAuthHeaders({ tenantKeyId: "", apiKey: "abc" })).toThrow(
      TmsAuthenticationError
    );
    expect(() => buildTmsAuthHeaders({ tenantKeyId: "t1", apiKey: "  " })).toThrow(
      TmsAuthenticationError
    );
  });

  it("derives non-reversible bucket fingerprint without leaking raw API key", () => {
    const bucket = deriveTenantBucketId(testCredentials.apiKey);
    expect(bucket).toMatch(/^key_[0-9a-f]{16}$/);
    expect(bucket).not.toContain(testCredentials.apiKey);
  });

  it("redacts Bearer tokens and key assignments from sanitized error messages", () => {
    const raw = `Failed with Bearer ${testCredentials.apiKey} and api_key=${testCredentials.apiKey}`;
    const cleaned = sanitizeTmsMessage(raw);
    expect(cleaned).not.toContain(testCredentials.apiKey);
    expect(cleaned).toContain("Bearer [REDACTED]");
    expect(cleaned).toContain("api_key=[REDACTED]");
  });
});

describe("TMS Rate Limiter (in-memory per-key pacing)", () => {
  it("allows first request immediately and paces subsequent requests at 30/min (2000ms)", async () => {
    let clock = 10_000;
    const sleeps: number[] = [];
    const limiter = new InMemoryTmsRateLimiter({
      requestsPerMinute: 30,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    await limiter.acquire("bucket-a");
    await limiter.acquire("bucket-a");
    await limiter.acquire("bucket-a");

    expect(sleeps).toEqual([2000, 2000]);
  });

  it("serializes concurrent callers safely without burst", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    let resolvedCount = 0;
    const limiter = new InMemoryTmsRateLimiter({
      requestsPerMinute: 60, // 1000ms spacing
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    await Promise.all(
      [1, 2, 3].map(async () => {
        await limiter.acquire("bucket-concurrent");
        resolvedCount += 1;
      })
    );

    expect(resolvedCount).toBe(3);
    expect(sleeps).toEqual([1000, 1000]);
    expect(clock).toBe(2000);
  });

  it("respects Retry-After cooldown windows", async () => {
    let clock = 5_000;
    const sleeps: number[] = [];
    const limiter = new InMemoryTmsRateLimiter({
      requestsPerMinute: 60,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    limiter.applyCooldown("bucket-cool", 7_500);
    await limiter.acquire("bucket-cool");
    expect(sleeps).toEqual([7_500]);
  });
});

describe("TMS Pagination", () => {
  it("handles single page and stops when next_page is null", async () => {
    const result = await fetchAllPages(async () => ({ items: [{ id: 1 }], nextPage: null }));
    expect(result.completed).toBe(true);
    expect(result.pagesFetched).toBe(1);
    expect(result.items).toEqual([{ id: 1 }]);
  });

  it("fetches multiple pages sequentially until next_page is null", async () => {
    const pages: Record<number, { items: number[]; nextPage: number | null }> = {
      1: { items: [1, 2], nextPage: 2 },
      2: { items: [3, 4], nextPage: 3 },
      3: { items: [5], nextPage: null },
    };
    const result = await fetchAllPages(async (page) => pages[page], { perPage: 50 });
    expect(result.completed).toBe(true);
    expect(result.pagesFetched).toBe(3);
    expect(result.items).toEqual([1, 2, 3, 4, 5]);
  });

  it("handles empty page cleanly without looping", async () => {
    const result = await fetchAllPages(async () => ({ items: [], nextPage: 2 }));
    expect(result.completed).toBe(true);
    expect(result.items).toEqual([]);
    expect(result.pagesFetched).toBe(1);
  });

  it("detects malformed next_page metadata", async () => {
    const result = await fetchAllPages(async () => ({
      items: [1],
      nextPage: -1,
    }));
    expect(result.completed).toBe(false);
    expect(result.error).toBeInstanceOf(TmsValidationError);
  });

  it("detects pagination loops and enforces maxPages limit", async () => {
    const loopResult = await fetchAllPages(async () => ({ items: [1], nextPage: 1 }));
    expect(loopResult.completed).toBe(false);
    expect(loopResult.error?.message).toMatch(/loop detected/i);

    const maxPagesResult = await fetchAllPages(
      async (page) => ({ items: [page], nextPage: page + 1 }),
      { maxPages: 2 }
    );
    expect(maxPagesResult.completed).toBe(false);
    expect(maxPagesResult.pagesFetched).toBe(2);
    expect(maxPagesResult.items).toEqual([1, 2]);
  });

  it("preserves already-fetched items if a later page fails", async () => {
    const result = await fetchAllPages(async (page) => {
      if (page === 1) {
        return { items: ["a", "b"], nextPage: 2 };
      }
      throw new TmsServerError("Boom on page 2");
    });
    expect(result.completed).toBe(false);
    expect(result.pagesFetched).toBe(1);
    expect(result.items).toEqual(["a", "b"]);
    expect(result.error).toBeInstanceOf(TmsServerError);
  });
});

describe("TMS Retry Policy & Client Reliability", () => {
  it("retries HTTP 500 on GET and succeeds on subsequent attempt", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Temporary failure" } }, 500))
      .mockResolvedValueOnce(jsonResponse({ awb: "AWB-1", status: "open" }, 200));

    const client = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 3, retryBaseDelayMs: 1 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    const shipment = await client.getShipment(testCredentials, "AWB-1", {
      correlationId: "corr-retry-500",
    });
    expect(shipment.awb).toBe("AWB-1");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const sentHeaders = fetchImpl.mock.calls[0][1]?.headers as Record<string, string>;
    expect(sentHeaders["X-Request-Id"]).toBe("corr-retry-500");
  });

  it("stops after maxAttempts on repeated HTTP 500", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResponse({ error: { message: "Down" } }, 500));

    const client = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 3, retryBaseDelayMs: 1 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    await expect(client.getShipment(testCredentials, "AWB-1")).rejects.toBeInstanceOf(
      TmsServerError
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry HTTP 400 or 401", async () => {
    const fetch400 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: { message: "Bad payload" } }, 400));
    const client400 = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 3 },
      {
        fetchImpl: fetch400,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );
    await expect(client400.getShipment(testCredentials, "BAD")).rejects.toBeInstanceOf(
      TmsValidationError
    );
    expect(fetch400).toHaveBeenCalledTimes(1);

    const fetch401 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ error: { code: "UNAUTHORIZED", message: "Missing or invalid API key" } }, 401)
      );
    const client401 = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 3 },
      {
        fetchImpl: fetch401,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );
    await expect(client401.listNdrs(testCredentials)).rejects.toBeInstanceOf(
      TmsAuthenticationError
    );
    expect(fetch401).toHaveBeenCalledTimes(1);
  });

  it("handles HTTP 429 Retry-After header and applies cooldown", async () => {
    const applyCooldown = vi.fn();
    const sleeps: number[] = [];
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: "Rate limited" } }, 429, { "retry-after": "2" })
      )
      .mockResolvedValueOnce(jsonResponse({ items: [], next_page: null }, 200));

    const client = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 2, retryMaxDelayMs: 5000 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    const page = await client.listNdrs(testCredentials, { status: "open" });
    expect(page.items).toEqual([]);
    expect(applyCooldown).toHaveBeenCalledWith(expect.any(String), 2000);
    expect(sleeps).toEqual([2000]);
  });

  it("retries network errors on GET and maps timeouts on POST to outcomeUnknown without blind retry", async () => {
    const fetchNet = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(jsonResponse({ pincode: "560001", serviceable: true }, 200));

    const netClient = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 2, retryBaseDelayMs: 1 },
      {
        fetchImpl: fetchNet,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );
    expect((await netClient.checkPincode(testCredentials, "560001")).serviceable).toBe(true);
    expect(fetchNet).toHaveBeenCalledTimes(2);

    const fetchTimeout = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        })
    );
    const timeoutClient = new TmsClient(
      { baseUrl: "https://tms.example.test", timeoutMs: 25, maxRetries: 3 },
      {
        fetchImpl: fetchTimeout,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    let caught: unknown;
    try {
      await timeoutClient.scheduleReattempt(
        testCredentials,
        "AWB-1",
        { date: "2026-12-23", slot: "evening" },
        "idem-key-1"
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(TmsTimeoutError);
    expect((caught as TmsTimeoutError).outcomeUnknown).toBe(true);
    expect(fetchTimeout).toHaveBeenCalledTimes(1); // MUST NOT blind-retry ambiguous write
  });

  it("maps all standard HTTP error codes accurately", () => {
    expect(mapHttpStatusToTmsError(401, {})).toBeInstanceOf(TmsAuthenticationError);
    expect(mapHttpStatusToTmsError(403, {})).toBeInstanceOf(TmsAuthorizationError);
    expect(mapHttpStatusToTmsError(404, {})).toBeInstanceOf(TmsNotFoundError);
    expect(mapHttpStatusToTmsError(400, {})).toBeInstanceOf(TmsValidationError);
    expect(mapHttpStatusToTmsError(429, {})).toBeInstanceOf(TmsRateLimitError);
    expect(mapHttpStatusToTmsError(502, {})).toBeInstanceOf(TmsServerError);
    expect(mapHttpStatusToTmsError(418, {})).toBeInstanceOf(UnknownTmsError);
    expect(parseRetryAfterMs("5")).toBe(5000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });

  it("computes exponential backoff with bounded jitter", () => {
    const policy = new TmsRetryPolicy({
      maxAttempts: 4,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      jitterRatio: 0.25,
      random: () => 0.5, // zero jitter offset
    });
    expect(policy.computeDelayMs(1)).toBe(100);
    expect(policy.computeDelayMs(2)).toBe(200);
    expect(policy.computeDelayMs(3)).toBe(400);
    expect(policy.computeDelayMs(10)).toBe(1000);
  });
});

describe("TMS Idempotency & Lost-Response Reconciliation", () => {
  it("generates stable deterministic idempotency keys", () => {
    const key1 = generateIdempotencyKey({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "n1",
      operationType: "SCHEDULE_REATTEMPT",
      logicalActionId: "2026-12-23:evening",
    });
    const key2 = generateIdempotencyKey({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "n1",
      operationType: "SCHEDULE_REATTEMPT",
      logicalActionId: "2026-12-23:evening",
    });
    const key3 = generateIdempotencyKey({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "n1",
      operationType: "SCHEDULE_REATTEMPT",
      logicalActionId: "2026-12-24:morning",
    });
    expect(key1).toBe(key2);
    expect(key1).not.toBe(key3);
  });

  it("executes a write once and prevents duplicate execution on replay", async () => {
    const store = new InMemoryOperationStore();
    const service = new TmsIdempotencyService(store);
    const dispatch = vi.fn().mockResolvedValue({
      statusCode: 200,
      correlationId: "c1",
      data: { ok: true },
    });

    const input: CreateOperationInput = {
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "n1",
      operationType: "SCHEDULE_REATTEMPT",
      idempotencyKey: "op_reattempt_fixed",
      requestMetadata: { date: "2026-12-23", slot: "evening" },
    };

    const first = await service.execute(input, dispatch);
    const second = await service.execute(input, dispatch);

    expect(first.executed).toBe(true);
    expect(first.operation.status).toBe("SUCCEEDED");
    expect(second.executed).toBe(false);
    expect(second.reusedExisting).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith("op_reattempt_fixed");
  });

  it("marks lost response as UNKNOWN and prevents blind duplicate write", async () => {
    const store = new InMemoryOperationStore();
    const service = new TmsIdempotencyService(store);
    const dispatch = vi.fn().mockRejectedValue(
      new TmsTimeoutError("Response lost", { outcomeUnknown: true })
    );

    const input: CreateOperationInput = {
      brandId: "b1",
      shipmentId: "s1",
      operationType: "SCHEDULE_REATTEMPT",
      idempotencyKey: "op_reattempt_lost",
      requestMetadata: { date: "2026-12-23", slot: "evening" },
    };

    const first = await service.execute(input, dispatch);
    expect(first.operation.status).toBe("UNKNOWN");

    const replay = await service.execute(input, dispatch);
    expect(replay.executed).toBe(false);
    expect(replay.operation.status).toBe("UNKNOWN");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("reconciles UNKNOWN operation to SUCCEEDED when TMS timeline confirms success", async () => {
    const store = new InMemoryOperationStore();
    const idempotency = new TmsIdempotencyService(store);
    const input: CreateOperationInput = {
      brandId: "b1",
      shipmentId: "s1",
      operationType: "SCHEDULE_REATTEMPT",
      idempotencyKey: "op_reconcile_ok",
      requestMetadata: { date: "2026-12-23", slot: "evening" },
    };
    await idempotency.execute(input, async () => {
      throw new TmsTimeoutError("Response lost", { outcomeUnknown: true });
    });

    const mockClient = {
      getShipment: vi.fn().mockResolvedValue({
        awb: "AWB-1",
        status: "reattempt_scheduled",
        timeline: [{ event: "reattempt_scheduled", date: "2026-12-23", slot: "evening" }],
      }),
    } as unknown as TmsClient;

    const reconciler = new TmsReconciliationService(mockClient, store);
    const result = await reconciler.reconcileUnknownOperation(
      testCredentials,
      "AWB-1",
      "op_reconcile_ok"
    );

    expect(result.evidence.reconciled).toBe(true);
    expect(result.operation.status).toBe("SUCCEEDED");
  });

  it("preserves UNKNOWN when TMS shipment state does not confirm success", async () => {
    const store = new InMemoryOperationStore();
    const idempotency = new TmsIdempotencyService(store);
    const input: CreateOperationInput = {
      brandId: "b1",
      shipmentId: "s1",
      operationType: "SCHEDULE_REATTEMPT",
      idempotencyKey: "op_reconcile_pending",
      requestMetadata: { date: "2026-12-23", slot: "evening" },
    };
    await idempotency.execute(input, async () => {
      throw new TmsTimeoutError("Response lost", { outcomeUnknown: true });
    });

    const mockClient = {
      getShipment: vi.fn().mockResolvedValue({
        awb: "AWB-1",
        status: "ndr_open",
        timeline: [{ event: "ndr_created" }],
      }),
    } as unknown as TmsClient;

    const reconciler = new TmsReconciliationService(mockClient, store);
    const result = await reconciler.reconcileUnknownOperation(
      testCredentials,
      "AWB-1",
      "op_reconcile_pending"
    );

    expect(result.evidence.reconciled).toBe(false);
    expect(result.operation.status).toBe("UNKNOWN");
  });
});
