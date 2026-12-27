import { createHmac } from "node:crypto";
import {
  DataProvenance,
  NdrReasonCode,
  OutcomeVerificationStatus,
  PaymentMode,
  Prisma,
  type PrismaClient,
  RecoveryActionCode,
  RecoveryOutcomeType,
  ShipmentOperationType,
} from "@prisma/client";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import {
  DecisionShadowService,
  HistoricalOutcomeImporter,
  InMemoryDecisionLogSink,
  InMemoryOutcomePersistenceAdapter,
  PrismaDecisionLogSink,
  PrismaOutcomePersistenceAdapter,
  RecoveryOutcomeService,
  TmsOutcomeCollectorService,
} from "../src/modules/intelligence";
import { BackgroundJobWorker, type JobRepository, type ReminderService } from "../src/modules/jobs";
import { issueOpsSessionToken, type OpsOperatorRecord } from "../src/modules/ops";
import type { TmsClient } from "../src/modules/tms";

describe("Phase 8 — Operational Data Acquisition & Intelligence Instrumentation", () => {
  it("PrismaOutcomePersistenceAdapter persists outcome event and state atomically in one transaction", async () => {
    const createEvent = vi.fn().mockResolvedValue({});
    const upsertState = vi.fn().mockResolvedValue({});
    const mockPrisma = {
      recoveryOutcomeEvent: { findUnique: vi.fn().mockResolvedValue(null) },
      recoveryOutcomeState: { findUnique: vi.fn().mockResolvedValue(null) },
      outcomeIngestionError: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
        await fn({
          recoveryOutcomeEvent: { create: createEvent },
          recoveryOutcomeState: { upsert: upsertState },
        });
      }),
    } as unknown as PrismaClient;

    const adapter = new PrismaOutcomePersistenceAdapter(mockPrisma);
    const svc = new RecoveryOutcomeService(adapter);
    const res = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_tx_1",
      brandId: "11111111-1111-1111-1111-111111111111",
      shipmentId: "22222222-2222-2222-2222-222222222222",
      outcomeType: RecoveryOutcomeType.DELIVERED,
      verificationStatus: OutcomeVerificationStatus.VERIFIED,
      provenance: DataProvenance.OBSERVED,
      sourceSystem: "TMS_WEBHOOK",
      occurredAt: new Date("2026-12-24T12:00:00Z"),
    });

    expect(res.status).toBe("ACCEPTED");
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(upsertState).toHaveBeenCalledTimes(1);
  });

  it("PrismaDecisionLogSink prevents concurrent execution overwrites and duplicate P2002 rewards", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002",
      clientVersion: "6.19.3",
    });
    const mockPrisma = {
      recoveryDecisionLog: {
        create: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
        findUnique: vi.fn().mockResolvedValue({
          brandId: "b1",
          provenance: DataProvenance.OBSERVED,
          humanOverridden: false,
        }),
      },
      recoveryRewardEvent: {
        create: vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(p2002),
      },
    } as unknown as PrismaClient;

    const sink = new PrismaDecisionLogSink(mockPrisma);
    expect(
      await sink.updateExecution("dec_1", {
        executedAction: RecoveryActionCode.OFFER_REATTEMPT,
        executedAt: "2026-12-24T12:00:00Z",
        executionStatus: "SUCCEEDED",
        humanOverridden: false,
      })
    ).toBe(true);
    // Second concurrent execution attempt is rejected
    expect(
      await sink.updateExecution("dec_1", {
        executedAction: RecoveryActionCode.HUMAN_REVIEW,
        executedAt: "2026-12-24T12:01:00Z",
        executionStatus: "SUCCEEDED",
        humanOverridden: false,
      })
    ).toBe(false);

    const rewardPayload = {
      rewardVersion: "reward-v2",
      rewardStatus: "COMPUTED" as const,
      deliveryReward: 1,
      engagementReward: 0,
      acceptanceReward: 0,
      avoidedRtoReward: 0,
      operationalCost: 0,
      policyPenalty: 0,
      totalReward: 1,
    };
    expect(await sink.saveRewardAttribution("dec_1", undefined, rewardPayload)).toBe("SAVED");
    expect(await sink.saveRewardAttribution("dec_1", undefined, rewardPayload)).toBe("DUPLICATE");
  });

  it("TmsOutcomeCollectorService paginates listAllNdrs, tolerates 500s, and tracks status", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const outcomeSvc = new RecoveryOutcomeService(store);
    const mockTms = {
      listAllNdrs: vi.fn().mockResolvedValue({
        items: [
          { ndr_id: "n1", awb: "AWB-OK" },
          { ndr_id: "n2", awb: "AWB-500" },
          { ndr_id: "n3", awb: "AWB-UNMAPPED" },
        ],
        pagesFetched: 1,
        nextPage: null,
        completed: true,
      }),
      getShipment: vi
        .fn()
        .mockResolvedValueOnce({
          awb: "AWB-OK",
          status: "REATTEMPT_SCHEDULED",
          timeline: [{ at: "2026-12-24T10:00:00Z", event: "REATTEMPT_SCHEDULED" }],
        })
        .mockRejectedValueOnce(new Error("HTTP 500")),
    } as unknown as TmsClient;

    const collector = new TmsOutcomeCollectorService(mockTms, outcomeSvc);
    const summary = await collector.collectFromTms(
      { tenantKeyId: "t1", apiKey: "key" },
      {
        maxShipmentsPerCycle: 10,
        resolveShipmentByAwb: async (awb) =>
          awb === "AWB-UNMAPPED" ? null : { brandId: "b1", shipmentId: `ship_${awb}` },
      }
    );

    expect(summary.shipmentsChecked).toBe(2);
    expect(summary.accepted).toBe(1);
    expect(summary.errors).toBe(1);
    expect(summary.skippedUnmapped).toBe(1);
    expect(collector.getStatusSnapshot().successCount).toBe(1);
    expect((await store.getShipmentState("ship_AWB-OK"))?.deliveredConfirmed).toBe(false);
  });

  it("Carrier outcome webhook enforces HMAC, replay window, source auth, and triggers delayed reward", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const outcomeSvc = new RecoveryOutcomeService(store);
    const decSink = new InMemoryDecisionLogSink();
    const shadowSvc = new DecisionShadowService(decSink);

    const dec = await shadowSvc.evaluateAndLogShadowDecision({
      brandId: "brand_a",
      shipmentId: "ship_wh_1",
      policyInput: {
        reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        paymentMode: PaymentMode.COD,
        attemptNo: 1,
        optedOut: false,
        allowedTmsOperations: [ShipmentOperationType.SCHEDULE_REATTEMPT],
      },
      context: {
        context_version: "v1",
        brand_id: "brand_a",
        ndr_reason: "CUSTOMER_NOT_REACHABLE",
        payment_mode: "COD",
        attempt_no: 1,
        customer_engaged: true,
        pincode_prefix2: "40",
        city: "Mumbai",
        hour_ist: 11,
        dow_ist: 3,
        previous_actions: [],
        verified_delivered_history_count: 0,
        verified_rto_history_count: 0,
      },
      authoritativeAction: RecoveryActionCode.OFFER_REATTEMPT,
      selectionReason: "deterministic_rule",
    });
    await shadowSvc.recordActionExecution({
      decisionId: dec.decisionId,
      executedAction: RecoveryActionCode.OFFER_REATTEMPT,
      executionStatus: "SUCCEEDED",
    });

    const webhookSecret = "carrier-webhook-super-secret-123456";
    const app = createApp({
      carrierWebhook: {
        webhookSecret,
        authorizedSource: "CARRIER_FEED",
        maxSkewSeconds: 300,
        outcomeService: outcomeSvc,
        shadowService: shadowSvc,
        resolveShipmentByAwbAndBrand: async (awb, brandCode) =>
          awb === "AWB-WH-1" && brandCode === "BRAND_A"
            ? { id: "ship_wh_1", brandId: "brand_a" }
            : null,
      },
    });

    const body = {
      externalEventId: "evt_deliv_1",
      awb: "AWB-WH-1",
      brandCode: "BRAND_A",
      eventType: "shipment.delivered",
      occurredAt: new Date().toISOString(),
      sourceSystem: "CARRIER_FEED",
    };
    const raw = JSON.stringify(body);
    const sig = `sha256=${createHmac("sha256", webhookSecret).update(raw).digest("hex")}`;
    const nowIso = new Date().toISOString();

    // Invalid signature -> 401
    const badSig = await request(app)
      .post("/api/webhooks/carrier/outcomes")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", "sha256=" + "0".repeat(64))
      .set("x-webhook-timestamp", nowIso)
      .send(raw);
    expect(badSig.status).toBe(401);

    // Replay old timestamp -> 401
    const oldTs = await request(app)
      .post("/api/webhooks/carrier/outcomes")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", sig)
      .set("x-webhook-timestamp", "2020-01-01T00:00:00Z")
      .send(raw);
    expect(oldTs.status).toBe(401);

    // Valid webhook -> 200 + ATTRIBUTED reward
    const ok = await request(app)
      .post("/api/webhooks/carrier/outcomes")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", sig)
      .set("x-webhook-timestamp", nowIso)
      .send(raw);
    expect(ok.status).toBe(200);
    expect(ok.body.data.ingestionStatus).toBe("ACCEPTED");
    expect(ok.body.data.attributionStatus).toBe("ATTRIBUTED");
    expect(decSink.rewards.get(`${dec.decisionId}:reward-v3`)?.totalReward).toBe(1.0);
  });

  it("HistoricalOutcomeImporter dryRun audits rows without writing operational records", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const outcomeSvc = new RecoveryOutcomeService(store);
    const importer = new HistoricalOutcomeImporter(outcomeSvc);

    const dry = await importer.importRows(
      [
        {
          awb: "AWB-DRY-1",
          brandCode: "BRAND_A",
          ndrReason: "ADDRESS_ISSUE",
          finalOutcome: "DELIVERED",
          outcomeTimestamp: "2026-12-24T10:00:00Z",
          sourceIdentifier: "OPS_EXPORT_DEC",
        },
      ],
      async () => ({ id: "ship_dry_1", brandId: "brand_a" }),
      ["brand_a"],
      { dryRun: true }
    );
    expect(dry.dryRun).toBe(true);
    expect(dry.accepted).toBe(1);
    expect(store.history).toHaveLength(0);
  });

  it("HistoricalOutcomeImporter validates rows, rejects SIMULATED provenance, and enforces brand scope", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const outcomeSvc = new RecoveryOutcomeService(store);
    const importer = new HistoricalOutcomeImporter(outcomeSvc);

    const summary = await importer.importRows(
      [
        {
          awb: "AWB-IMP-1",
          brandCode: "BRAND_A",
          ndrReason: "ADDRESS_ISSUE",
          actualAction: "REQUEST_ADDRESS_CONFIRMATION",
          actionTimestamp: "2026-12-23T10:00:00Z",
          finalOutcome: "DELIVERED",
          outcomeTimestamp: "2026-12-24T10:00:00Z",
          sourceIdentifier: "OPS_EXPORT_DEC",
        },
        {
          awb: "AWB-IMP-2",
          brandCode: "BRAND_A",
          ndrReason: "ADDRESS_ISSUE",
          finalOutcome: "DELIVERED",
          outcomeTimestamp: "2026-12-24T10:00:00Z",
          sourceIdentifier: "BAD",
          provenance: "SIMULATED",
        },
        {
          awb: "AWB-IMP-3",
          brandCode: "BRAND_B",
          ndrReason: "ADDRESS_ISSUE",
          finalOutcome: "RTO",
          outcomeTimestamp: "2026-12-24T10:00:00Z",
          sourceIdentifier: "OPS_EXPORT_DEC",
        },
      ],
      async (awb, brandCode) => ({
        id: `ship_${awb}`,
        brandId: brandCode === "BRAND_A" ? "brand_a" : "brand_b",
      }),
      ["brand_a"]
    );

    expect(summary.totalRows).toBe(3);
    expect(summary.accepted).toBe(1);
    expect(summary.rejected).toBe(2);
  });

  it("Ops manual sync and import routes require auth and brand scope; BackgroundJobWorker runs outcomeSync cleanly", async () => {
    const secret = "phase8-ops-sync-secret-1234567890";
    const directory: OpsOperatorRecord[] = [
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
    ];
    const token = issueOpsSessionToken(
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
      secret,
      3600
    );

    const runManualOutcomeSync = vi.fn().mockResolvedValue({
      shipmentsChecked: 2,
      accepted: 1,
      duplicates: 1,
      conflicts: 0,
      rejected: 0,
      errors: 0,
      skippedUnmapped: 0,
    });

    const app = createApp({
      ops: {
        opsAuthSecret: secret,
        operatorDirectory: directory,
        nodeEnv: "test",
        intelligence: {
          runManualOutcomeSync,
        },
      },
    });

    const unauth = await request(app).post("/api/ops/intelligence/outcomes/sync").send({});
    expect(unauth.status).toBe(401);

    const crossBrand = await request(app)
      .post("/api/ops/intelligence/outcomes/sync")
      .set("Authorization", `Bearer ${token}`)
      .send({ brandId: "brand_b" });
    expect(crossBrand.status).toBe(403);

    const ok = await request(app)
      .post("/api/ops/intelligence/outcomes/sync")
      .set("Authorization", `Bearer ${token}`)
      .send({ brandId: "brand_a" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.summary.shipmentsChecked).toBe(2);

    // BackgroundJobWorker outcomeSync startup & shutdown
    const syncSpy = vi.fn().mockResolvedValue(undefined);
    const mockJobRepo = {
      claimNextDueJob: vi.fn().mockResolvedValue(null),
      recoverExpiredLeases: vi.fn().mockResolvedValue(0),
    } as unknown as JobRepository;
    const worker = new BackgroundJobWorker(mockJobRepo, {} as ReminderService, {
      pollIntervalMs: 5000,
      concurrency: 1,
      leaseDurationMs: 10000,
      outcomeSync: { intervalMs: 5000, runSync: syncSpy },
    });
    worker.start();
    await new Promise((r) => setTimeout(r, 30));
    await worker.stop();
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("TmsOutcomeCollectorService triggers delayed reward attribution for ACCEPTED DELIVERED outcomes", async () => {
    const sink = new InMemoryDecisionLogSink();
    const shadow = new DecisionShadowService(sink);
    const outcomeService = new RecoveryOutcomeService(new InMemoryOutcomePersistenceAdapter());

    const decision = await shadow.evaluateAndLogShadowDecision({
      decisionId: "dec-tms-attr-1",
      brandId: "brand_a",
      shipmentId: "ship-tms-1",
      ndrEventId: "ndr-tms-1",
      policyInput: {
        reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        paymentMode: PaymentMode.COD,
        attemptNo: 1,
        optedOut: false,
        allowedTmsOperations: [ShipmentOperationType.SCHEDULE_REATTEMPT],
      },
      context: {
        context_version: "v1",
        brand_id: "brand_a",
        ndr_reason: "CUSTOMER_NOT_REACHABLE",
        payment_mode: "COD",
        attempt_no: 1,
        customer_engaged: true,
        pincode_prefix2: "56",
        city: "Bengaluru",
        hour_ist: 11,
        dow_ist: 2,
        previous_actions: [],
        verified_delivered_history_count: 0,
        verified_rto_history_count: 0,
      },
      authoritativeAction: RecoveryActionCode.OFFER_REATTEMPT,
      selectionReason: "deterministic_reattempt",
    });

    await shadow.recordActionExecution({
      decisionId: decision.decisionId,
      executedAction: RecoveryActionCode.OFFER_REATTEMPT,
      executionStatus: "SUCCEEDED",
    });

    const mockTms = {
      getShipment: vi.fn().mockResolvedValue({
        awb: "AWB_TMS_1",
        status: "DELIVERED",
        timeline: [
          {
            event: "DELIVERED",
            at: new Date(Date.now() + 60_000).toISOString(),
          },
        ],
      }),
    } as unknown as TmsClient;

    const collector = new TmsOutcomeCollectorService(mockTms, outcomeService, shadow);
    const summary = await collector.syncShipmentOutcomes(
      { apiKey: "test-key", tenantId: "brand_a" },
      [
        {
          brandId: "brand_a",
          shipmentId: "ship-tms-1",
          ndrEventId: "ndr-tms-1",
          awb: "AWB_TMS_1",
        },
      ]
    );

    expect(summary.accepted).toBe(1);
    const savedReward = sink.rewards.get(`${decision.decisionId}:reward-v3`);
    expect(savedReward).toBeDefined();
    expect(savedReward?.deliveryReward).toBe(1.0);
  });
});
