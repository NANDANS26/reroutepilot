import { randomUUID } from "node:crypto";
import { NdrProcessingStatus, NdrReasonCode, PaymentMode, ShipmentStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { computePhoneHash } from "../src/shared/phoneHash";
import { TmsClient, type TmsNdrRecord } from "../src/modules/tms";
import {
  NdrIntegrityError,
  NdrSyncService,
  NdrValidationError,
  normalizeTmsNdrRecord,
  planShipmentUpsert,
  type BrandSummary,
  type NdrSyncContext,
  type NdrSyncRepository,
  type NormalizedNdrRecord,
  type PersistNdrRecordResult,
  type PersistedNdrEventRecord,
  type PersistedShipmentRecord,
} from "../src/modules/ndr";

const TEST_SECRET = "test-phone-hash-secret-32-chars!!";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeRawNdr(overrides: Partial<TmsNdrRecord> = {}): TmsNdrRecord {
  return {
    ndr_id: "NDR-001",
    awb: "AWB-1001",
    brand: "demo-brand",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off",
    attempt_no: 1,
    attempted_at: "2026-12-22T10:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    status: "open",
    customer: {
      external_id: "CUST-1",
      name: "Test Customer",
      phone: "9876500001",
      preferred_language: "hinglish",
    },
    address: {
      line1: "12 Example Lane",
      landmark: "Near Metro",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
    },
    items: [{ sku: "SKU-1", name: "Sample Tee", qty: 1 }],
    ...overrides,
  };
}

interface TimelineRow {
  brandId: string;
  shipmentId: string;
  ndrEventId?: string;
  eventType: string;
}

interface CustomerRow {
  id: string;
  brandId: string;
  phoneHash: string;
  phoneLast4: string | null;
}

/**
 * In-memory test double for NdrSyncRepository that mirrors the database
 * uniqueness, cross-tenant checks, older-event protection, and timeline rules.
 * NOTE: Used for service unit/workflow tests; does NOT verify live PostgreSQL DDL.
 */
class InMemoryNdrSyncRepository implements NdrSyncRepository {
  public readonly brands = new Map<string, BrandSummary>();
  public readonly customers = new Map<string, CustomerRow>();
  public readonly shipments = new Map<string, PersistedShipmentRecord>();
  public readonly ndrEvents = new Map<string, PersistedNdrEventRecord>();
  public readonly timeline: TimelineRow[] = [];
  public failOnNdrId: string | null = null;

  async findBrandById(brandId: string): Promise<BrandSummary | null> {
    return this.brands.get(brandId) ?? null;
  }

  async ensureBrandByCode(brandCode: string): Promise<BrandSummary> {
    const normalized =
      brandCode
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, "_") || "DEFAULT";
    for (const brand of this.brands.values()) {
      if (brand.code.toUpperCase() === normalized) {
        return brand;
      }
    }
    const created: BrandSummary = {
      id: `brand-${normalized.toLowerCase()}`,
      code: normalized,
      isActive: true,
    };
    this.brands.set(created.id, created);
    return created;
  }

  async persistNormalizedNdr(params: {
    tenantKeyId: string;
    brandId: string;
    record: NormalizedNdrRecord;
  }): Promise<PersistNdrRecordResult> {
    const { tenantKeyId, brandId, record } = params;

    if (this.failOnNdrId && record.externalNdrId === this.failOnNdrId) {
      throw new Error(`Simulated DB write failure for ${record.externalNdrId}`);
    }

    const customerKey = `${brandId}:${record.customer.phoneHash}`;
    let customer = this.customers.get(customerKey);
    if (!customer) {
      customer = {
        id: randomUUID(),
        brandId,
        phoneHash: record.customer.phoneHash,
        phoneLast4: record.customer.phoneLast4,
      };
      this.customers.set(customerKey, customer);
    }

    const shipmentKey = `${tenantKeyId}:${record.awb}`;
    const existingShipment = this.shipments.get(shipmentKey) ?? null;
    if (existingShipment && existingShipment.brandId !== brandId) {
      throw new NdrIntegrityError("TENANT_BRAND_MISMATCH", "Cross-brand shipment conflict.");
    }

    const plan = planShipmentUpsert(existingShipment, record);
    let shipment: PersistedShipmentRecord;

    if (plan.action === "CREATE") {
      shipment = {
        id: randomUUID(),
        tenantKeyId,
        brandId,
        customerId: customer.id,
        awb: record.awb,
        status: plan.nextStatus,
        paymentMode: record.paymentMode,
        codAmount: plan.codAmount,
        addressLine1: plan.addressLine1,
        addressLine2: plan.addressLine2,
        landmark: plan.landmark,
        city: plan.city,
        state: plan.state,
        pincode: plan.pincode,
      };
      this.shipments.set(shipmentKey, shipment);
      this.timeline.push({ brandId, shipmentId: shipment.id, eventType: "SHIPMENT_CREATED" });
    } else if (plan.action === "UPDATE" && existingShipment) {
      shipment = {
        ...existingShipment,
        status: plan.nextStatus,
        paymentMode: record.paymentMode,
        codAmount: plan.codAmount,
        addressLine1: plan.addressLine1,
        addressLine2: plan.addressLine2,
        landmark: plan.landmark,
        city: plan.city,
        state: plan.state,
        pincode: plan.pincode,
      };
      this.shipments.set(shipmentKey, shipment);
      this.timeline.push({ brandId, shipmentId: shipment.id, eventType: "SHIPMENT_UPDATED" });
    } else {
      shipment = existingShipment!;
    }

    const ndrKey = `${tenantKeyId}:${record.externalNdrId}`;
    const existingNdr = this.ndrEvents.get(ndrKey);

    if (!existingNdr) {
      const created: PersistedNdrEventRecord = {
        id: randomUUID(),
        tenantKeyId,
        brandId,
        shipmentId: shipment.id,
        externalNdrId: record.externalNdrId,
        reasonCode: record.reasonCode,
        rawReasonCode: record.rawReasonCode,
        courierRemark: record.courierRemark,
        attemptNo: record.attemptNo,
        attemptedAt: record.attemptedAt,
        processingStatus: record.isClosedInTms
          ? NdrProcessingStatus.RESOLVED
          : NdrProcessingStatus.PENDING,
      };
      this.ndrEvents.set(ndrKey, created);
      this.timeline.push({
        brandId,
        shipmentId: shipment.id,
        ndrEventId: created.id,
        eventType: "NDR_DETECTED",
      });
      return {
        outcome: "CREATED",
        shipmentId: shipment.id,
        ndrEventId: created.id,
        duplicateSkipped: false,
      };
    }

    if (existingNdr.brandId !== brandId || existingNdr.shipmentId !== shipment.id) {
      throw new NdrIntegrityError("NDR_SHIPMENT_MISMATCH", "NDR belongs to another shipment.");
    }

    if (record.attemptedAt.getTime() < existingNdr.attemptedAt.getTime()) {
      return {
        outcome: "UNCHANGED",
        shipmentId: shipment.id,
        ndrEventId: existingNdr.id,
        duplicateSkipped: true,
      };
    }

    const nextStatus =
      record.isClosedInTms && existingNdr.processingStatus === NdrProcessingStatus.PENDING
        ? NdrProcessingStatus.RESOLVED
        : existingNdr.processingStatus;

    const changed =
      existingNdr.reasonCode !== record.reasonCode ||
      existingNdr.courierRemark !== record.courierRemark ||
      existingNdr.attemptNo !== record.attemptNo ||
      existingNdr.attemptedAt.getTime() !== record.attemptedAt.getTime() ||
      existingNdr.processingStatus !== nextStatus;

    if (!changed) {
      return {
        outcome: "UNCHANGED",
        shipmentId: shipment.id,
        ndrEventId: existingNdr.id,
        duplicateSkipped: true,
      };
    }

    this.ndrEvents.set(ndrKey, {
      ...existingNdr,
      reasonCode: record.reasonCode,
      rawReasonCode: record.rawReasonCode,
      courierRemark: record.courierRemark,
      attemptNo: record.attemptNo,
      attemptedAt: record.attemptedAt,
      processingStatus: nextStatus,
    });
    this.timeline.push({
      brandId,
      shipmentId: shipment.id,
      ndrEventId: existingNdr.id,
      eventType: nextStatus === NdrProcessingStatus.RESOLVED ? "NDR_CLOSED" : "NDR_UPDATED",
    });

    return {
      outcome: "UPDATED",
      shipmentId: shipment.id,
      ndrEventId: existingNdr.id,
      duplicateSkipped: false,
    };
  }
}

function makeContext(overrides: Partial<NdrSyncContext> = {}): NdrSyncContext {
  return {
    tenantKeyId: "tenant-1",
    brandId: "brand-1",
    expectedBrandCode: "demo-brand",
    credentials: { tenantKeyId: "tenant-1", apiKey: "sk_test_secret_123456" },
    phoneHashSecret: TEST_SECRET,
    statusFilter: "open",
    ...overrides,
  };
}

function makeTmsClient(fetchImpl: typeof fetch): TmsClient {
  return new TmsClient(
    { baseUrl: "https://tms.example.test", maxRetries: 2, retryBaseDelayMs: 1 },
    {
      fetchImpl,
      rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
      sleep: async () => {},
    }
  );
}

describe("NDR Normalization & Validation", () => {
  it("normalizes a valid NDR record without putting raw PII into safeSourceMetadata", () => {
    const normalized = normalizeTmsNdrRecord(makeRawNdr(), {
      phoneHashSecret: TEST_SECRET,
      expectedBrandCode: "demo-brand",
    });

    expect(normalized.externalNdrId).toBe("NDR-001");
    expect(normalized.reasonCode).toBe(NdrReasonCode.CUSTOMER_NOT_REACHABLE);
    expect(normalized.paymentMode).toBe(PaymentMode.COD);
    expect(normalized.codAmount).toBe("499.00");
    expect(normalized.customer.phoneHash).toBe(computePhoneHash("9876500001", TEST_SECRET));
    expect(normalized.customer.phoneLast4).toBe("0001");
    expect(JSON.stringify(normalized.safeSourceMetadata)).not.toContain("9876500001");
    expect(JSON.stringify(normalized.safeSourceMetadata)).not.toContain("12 Example Lane");
  });

  it("maps unknown reason codes to OTHER while preserving rawReasonCode", () => {
    const normalized = normalizeTmsNdrRecord(
      makeRawNdr({ reason_code: "WEATHER_DELAY_CUSTOM" }),
      { phoneHashSecret: TEST_SECRET }
    );
    expect(normalized.reasonCode).toBe(NdrReasonCode.OTHER);
    expect(normalized.rawReasonCode).toBe("WEATHER_DELAY_CUSTOM");
  });

  it("rejects missing required identifiers, invalid timestamp, invalid attempt_no, and negative COD", () => {
    expect(() =>
      normalizeTmsNdrRecord(makeRawNdr({ ndr_id: "" }), { phoneHashSecret: TEST_SECRET })
    ).toThrow(NdrValidationError);

    expect(() =>
      normalizeTmsNdrRecord(makeRawNdr({ attempted_at: "not-a-date" }), {
        phoneHashSecret: TEST_SECRET,
      })
    ).toThrow(NdrValidationError);

    expect(() =>
      normalizeTmsNdrRecord(makeRawNdr({ attempt_no: 0 }), { phoneHashSecret: TEST_SECRET })
    ).toThrow(NdrValidationError);

    expect(() =>
      normalizeTmsNdrRecord(makeRawNdr({ cod_amount: -50 }), { phoneHashSecret: TEST_SECRET })
    ).toThrow(NdrValidationError);
  });

  it("handles missing optional customer and phone without inventing a phone number", () => {
    const normalized = normalizeTmsNdrRecord(
      makeRawNdr({ customer: null }),
      { phoneHashSecret: TEST_SECRET }
    );
    expect(normalized.customer.hasPhone).toBe(false);
    expect(normalized.customer.phoneLast4).toBeNull();
    expect(normalized.customer.phoneHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects incoming brand mismatch", () => {
    expect(() =>
      normalizeTmsNdrRecord(makeRawNdr({ brand: "other-brand" }), {
        phoneHashSecret: TEST_SECRET,
        expectedBrandCode: "demo-brand",
      })
    ).toThrow(/BRAND_MISMATCH|does not match/i);
  });
});

describe("Shipment Upsert Planning", () => {
  it("preserves missing address fields and protected local statuses when updating", () => {
    const existing: PersistedShipmentRecord = {
      id: "ship-1",
      tenantKeyId: "tenant-1",
      brandId: "brand-1",
      customerId: "cust-1",
      awb: "AWB-1001",
      status: ShipmentStatus.REATTEMPT_SCHEDULED,
      paymentMode: PaymentMode.COD,
      codAmount: "499.00",
      addressLine1: "Existing House 42",
      addressLine2: null,
      landmark: "Existing Gate",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
    };

    const incoming = normalizeTmsNdrRecord(
      makeRawNdr({
        address: { line1: null, landmark: null, city: null, pincode: null },
      }),
      { phoneHashSecret: TEST_SECRET }
    );

    const plan = planShipmentUpsert(existing, incoming);
    expect(plan.action).toBe("UNCHANGED");
    expect(plan.nextStatus).toBe(ShipmentStatus.REATTEMPT_SCHEDULED);
    expect(plan.addressLine1).toBe("Existing House 42");
    expect(plan.landmark).toBe("Existing Gate");
  });
});

describe("NdrSyncService End-to-End (with mocked TMS & in-memory repository)", () => {
  it("syncs one-page and multi-page NDR responses and returns COMPLETE", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [makeRawNdr()], next_page: 2 }))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [makeRawNdr({ ndr_id: "NDR-002", awb: "AWB-1002" })],
          next_page: null,
        })
      );

    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });

    const service = new NdrSyncService(makeTmsClient(fetchImpl), repo);
    const result = await service.syncTenantNdrs(makeContext());

    expect(result.status).toBe("COMPLETE");
    expect(result.pagesFetched).toBe(2);
    expect(result.totalFetched).toBe(2);
    expect(result.created).toBe(2);
    expect(repo.shipments.size).toBe(2);
    expect(repo.ndrEvents.size).toBe(2);
    expect(repo.timeline.filter((t) => t.eventType === "NDR_DETECTED")).toHaveLength(2);
  });

  it("handles empty response cleanly", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [], next_page: null }));
    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });

    const service = new NdrSyncService(makeTmsClient(fetchImpl), repo);
    const result = await service.syncTenantNdrs(makeContext());

    expect(result.status).toBe("COMPLETE");
    expect(result.totalFetched).toBe(0);
    expect(result.errors).toEqual([]);
  });

  it("recovers from retryable 500 and fails cleanly on 401 authentication error", async () => {
    const fetchRetry = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Flaky 500" } }, 500))
      .mockResolvedValueOnce(jsonResponse({ items: [makeRawNdr()], next_page: null }));

    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });

    const okResult = await new NdrSyncService(makeTmsClient(fetchRetry), repo).syncTenantNdrs(
      makeContext()
    );
    expect(okResult.status).toBe("COMPLETE");
    expect(okResult.created).toBe(1);

    const fetch401 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Invalid key" } }, 401));
    const authFail = await new NdrSyncService(makeTmsClient(fetch401), repo).syncTenantNdrs(
      makeContext()
    );
    expect(authFail.status).toBe("FAILED");
    expect(authFail.errors[0]?.code).toBe("TMS_AUTHENTICATION_ERROR");
  });

  it("handles malformed TMS response gracefully", async () => {
    const fetchBad = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ unexpected: true }));
    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });

    const res = await new NdrSyncService(makeTmsClient(fetchBad), repo).syncTenantNdrs(
      makeContext()
    );
    expect(res.status).toBe("FAILED");
    expect(res.errors[0]?.stage).toBe("retrieval");
  });

  it("deduplicates repeated NDR syncs and prevents duplicate timeline entries", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResponse({ items: [makeRawNdr()], next_page: null }));

    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });
    const service = new NdrSyncService(makeTmsClient(fetchImpl), repo);

    const first = await service.syncTenantNdrs(makeContext());
    const second = await service.syncTenantNdrs(makeContext());

    expect(first.created).toBe(1);
    expect(second.created).toBe(0);
    expect(second.unchanged).toBe(1);
    expect(second.duplicatesSkipped).toBe(1);
    expect(repo.ndrEvents.size).toBe(1);
    expect(repo.timeline).toHaveLength(2); // SHIPMENT_CREATED + NDR_DETECTED only once
  });

  it("handles concurrent duplicate syncs without creating duplicate NDRs", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResponse({ items: [makeRawNdr()], next_page: null }));

    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });
    const service = new NdrSyncService(makeTmsClient(fetchImpl), repo);

    const [a, b] = await Promise.all([
      service.syncTenantNdrs(makeContext()),
      service.syncTenantNdrs(makeContext()),
    ]);

    expect(a.created + b.created).toBe(1);
    expect(a.unchanged + b.unchanged).toBe(1);
    expect(repo.ndrEvents.size).toBe(1);
  });

  it("supports multiple NDR events for one shipment and ignores older events", async () => {
    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });

    const fetchPage1 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        items: [
          makeRawNdr({ ndr_id: "NDR-1", attempt_no: 1, attempted_at: "2026-12-22T10:00:00.000Z" }),
          makeRawNdr({
            ndr_id: "NDR-2",
            attempt_no: 2,
            reason_code: "ADDRESS_ISSUE",
            attempted_at: "2026-12-22T14:00:00.000Z",
          }),
        ],
        next_page: null,
      })
    );

    const service1 = new NdrSyncService(makeTmsClient(fetchPage1), repo);
    const res1 = await service1.syncTenantNdrs(makeContext());
    expect(res1.created).toBe(2);
    expect(repo.shipments.size).toBe(1);
    expect(repo.ndrEvents.size).toBe(2);

    // Older timestamp for NDR-2 must not overwrite newer NDR-2
    const fetchOlder = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        items: [
          makeRawNdr({
            ndr_id: "NDR-2",
            attempt_no: 1,
            courier_remark: "Stale remark",
            attempted_at: "2026-12-22T09:00:00.000Z",
          }),
        ],
        next_page: null,
      })
    );
    const resOlder = await new NdrSyncService(makeTmsClient(fetchOlder), repo).syncTenantNdrs(
      makeContext()
    );
    expect(resOlder.unchanged).toBe(1);
    expect(repo.ndrEvents.get("tenant-1:NDR-2")?.courierRemark).toBe("Phone switched off");

    // Newer update for NDR-2 updates it and logs NDR_UPDATED
    const fetchNewer = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        items: [
          makeRawNdr({
            ndr_id: "NDR-2",
            attempt_no: 2,
            reason_code: "ADDRESS_ISSUE",
            courier_remark: "Landmark needed",
            attempted_at: "2026-12-22T15:00:00.000Z",
          }),
        ],
        next_page: null,
      })
    );
    const resNewer = await new NdrSyncService(makeTmsClient(fetchNewer), repo).syncTenantNdrs(
      makeContext()
    );
    expect(resNewer.updated).toBe(1);
    expect(repo.ndrEvents.get("tenant-1:NDR-2")?.courierRemark).toBe("Landmark needed");
    expect(repo.timeline.some((t) => t.eventType === "NDR_UPDATED")).toBe(true);
  });

  it("isolates customers by brand for the same phone number and prevents cross-brand shipment collision", async () => {
    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "brand-one", isActive: true });
    repo.brands.set("brand-2", { id: "brand-2", code: "brand-two", isActive: true });

    const fetch1 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ items: [makeRawNdr({ brand: "brand-one" })], next_page: null })
    );
    const fetch2 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ items: [makeRawNdr({ brand: "brand-two" })], next_page: null })
    );

    // Different tenants, same phone -> two distinct brand-scoped customer rows
    await new NdrSyncService(makeTmsClient(fetch1), repo).syncTenantNdrs(
      makeContext({ tenantKeyId: "tenant-1", brandId: "brand-1", expectedBrandCode: "brand-one" })
    );
    await new NdrSyncService(makeTmsClient(fetch2), repo).syncTenantNdrs(
      makeContext({ tenantKeyId: "tenant-2", brandId: "brand-2", expectedBrandCode: "brand-two" })
    );
    expect(repo.customers.size).toBe(2);

    // Same tenantKeyId + AWB under a different brandId must be rejected
    const fetchCollision = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ items: [makeRawNdr({ ndr_id: "NDR-99", brand: "brand-two" })], next_page: null })
    );
    const collisionRes = await new NdrSyncService(
      makeTmsClient(fetchCollision),
      repo
    ).syncTenantNdrs(
      makeContext({ tenantKeyId: "tenant-1", brandId: "brand-2", expectedBrandCode: "brand-two" })
    );
    expect(collisionRes.status).toBe("FAILED");
    expect(collisionRes.errors[0]?.code).toBe("TENANT_BRAND_MISMATCH");
  });

  it("handles partial failures (invalid records, persistence failures, and later-page failure)", async () => {
    const repo = new InMemoryNdrSyncRepository();
    repo.brands.set("brand-1", { id: "brand-1", code: "demo-brand", isActive: true });
    repo.failOnNdrId = "NDR-FAIL";

    const fetchMixed = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        items: [
          makeRawNdr({ ndr_id: "NDR-OK-1", awb: "AWB-1" }),
          makeRawNdr({ ndr_id: "", awb: "AWB-BAD" }), // invalid
          makeRawNdr({ ndr_id: "NDR-FAIL", awb: "AWB-FAIL" }), // DB failure
          makeRawNdr({ ndr_id: "NDR-OK-2", awb: "AWB-2" }),
        ],
        next_page: null,
      })
    );

    const partial = await new NdrSyncService(makeTmsClient(fetchMixed), repo).syncTenantNdrs(
      makeContext()
    );
    expect(partial.status).toBe("PARTIAL");
    expect(partial.totalFetched).toBe(4);
    expect(partial.processed).toBe(2);
    expect(partial.created).toBe(2);
    expect(partial.invalidCount).toBe(1);
    expect(partial.failedCount).toBe(1);
    expect(partial.errors).toHaveLength(2);

    // Later-page failure preserves page 1 records and reports PARTIAL
    const fetchPage2Fail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [makeRawNdr({ ndr_id: "NDR-P1", awb: "AWB-P1" })],
          next_page: 2,
        })
      )
      .mockResolvedValue(jsonResponse({ error: { message: "Page 2 crashed" } }, 500));

    const page2Partial = await new NdrSyncService(
      makeTmsClient(fetchPage2Fail),
      repo
    ).syncTenantNdrs(makeContext());
    expect(page2Partial.status).toBe("PARTIAL");
    expect(page2Partial.created).toBe(1);
    expect(page2Partial.errors.some((e) => e.stage === "retrieval")).toBe(true);
  });

  it("syncAllBrandsFromTms ingests multi-brand paginated NDRs, retries transient failures, and is idempotent", async () => {
    const repo = new InMemoryNdrSyncRepository();
    const fetchMulti = vi
      .fn<typeof fetch>()
      // Page 1 transient 500 -> retried by TmsClient
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Temporary glitch" } }, 500))
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            makeRawNdr({ ndr_id: "NDR-M1", awb: "AWB-M1", brand: "Wakefit" }),
            makeRawNdr({ ndr_id: "NDR-M2", awb: "AWB-M2", brand: "boAt" }),
          ],
          page: 1,
          per_page: 2,
          total: 3,
          next_page: 2,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            makeRawNdr({ ndr_id: "NDR-M3", awb: "AWB-M3", brand: "Wakefit" }),
          ],
          page: 2,
          per_page: 2,
          total: 3,
          next_page: null,
        })
      );

    const service = new NdrSyncService(makeTmsClient(fetchMulti), repo);
    const first = await service.syncAllBrandsFromTms({
      tenantKeyId: "default",
      credentials: { tenantKeyId: "default", apiKey: "test-key" },
      phoneHashSecret: TEST_SECRET,
      statusFilter: "open",
      perPage: 2,
    });

    expect(first.status).toBe("COMPLETE");
    expect(service.getSyncStatus(true).pagesFetched).toBe(2);
    expect(first.totalFetched).toBe(3);
    expect(first.created).toBe(3);
    expect(repo.brands.size).toBe(2);
    expect(repo.shipments.size).toBe(3);
    expect(service.getSyncStatus(true).state).toBe("COMPLETED");
    expect(service.getSyncStatus(true).recordsFetched).toBe(3);

    // Repeated sync with same records is idempotent (no duplicate shipments or NDRs)
    const fetchRepeat = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: [
          makeRawNdr({ ndr_id: "NDR-M1", awb: "AWB-M1", brand: "Wakefit" }),
          makeRawNdr({ ndr_id: "NDR-M2", awb: "AWB-M2", brand: "boAt" }),
        ],
        page: 1,
        per_page: 2,
        total: 2,
        next_page: null,
      })
    );
    const secondService = new NdrSyncService(makeTmsClient(fetchRepeat), repo);
    const second = await secondService.syncAllBrandsFromTms({
      tenantKeyId: "default",
      credentials: { tenantKeyId: "default", apiKey: "test-key" },
      phoneHashSecret: TEST_SECRET,
    });
    expect(second.status).toBe("COMPLETE");
    expect(second.created).toBe(0);
    expect(second.unchanged).toBe(2);
    expect(second.duplicatesSkipped).toBe(2);
    expect(repo.shipments.size).toBe(3);
    expect(repo.ndrEvents.size).toBe(3);
  });
});
