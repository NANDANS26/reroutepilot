import {
  DataProvenance,
  DeliverySlot,
  NdrReasonCode,
  OutcomeVerificationStatus,
  PaymentMode,
  RecoveryActionCode,
  RecoveryOutcomeType,
  RewardStatus,
  ShipmentOperationType,
} from "@prisma/client";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import {
  computeRewardComponents,
  DecisionShadowService,
  evaluateActionEligibility,
  InMemoryDecisionLogSink,
  InMemoryOutcomePersistenceAdapter,
  RecoveryOutcomeService,
  SchedulingService,
} from "../src/modules/intelligence";
import { MlClient } from "../src/modules/ml";
import {
  OperatorIntelligenceService,
  TmsOutcomeCollectorService,
} from "../src/modules/intelligence";
import type { TmsClient } from "../src/modules/tms";
import { issueOpsSessionToken, type OpsOperatorRecord } from "../src/modules/ops";

describe("Phases 4-6 — Recovery Intelligence, Decision Shadow & Scheduling", () => {
  it("Phase 4: ingests verified outcomes idempotently, rejects unverified terminal outcomes, and detects conflicts", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const svc = new RecoveryOutcomeService(store);
    const t0 = new Date("2026-12-24T10:00:00Z");

    const unverifiedDeliv = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_unverified",
      brandId: "b1",
      shipmentId: "s1",
      outcomeType: RecoveryOutcomeType.DELIVERED,
      verificationStatus: OutcomeVerificationStatus.UNVERIFIED,
      provenance: DataProvenance.INFERRED,
      sourceSystem: "AI_AGENT",
      occurredAt: t0,
    });
    expect(unverifiedDeliv.status).toBe("REJECTED");
    expect(store.errors).toHaveLength(1);

    const sched = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_sched",
      brandId: "b1",
      shipmentId: "s1",
      outcomeType: RecoveryOutcomeType.REATTEMPT_SCHEDULED,
      verificationStatus: OutcomeVerificationStatus.VERIFIED,
      provenance: DataProvenance.OBSERVED,
      sourceSystem: "TMS_SANDBOX",
      actionAttempted: RecoveryActionCode.OFFER_REATTEMPT,
      actionTimestamp: t0,
      occurredAt: t0,
    });
    expect(sched.status).toBe("ACCEPTED");
    expect(sched.state?.deliveredConfirmed).toBe(false);
    expect(sched.state?.currentOutcome).toBe(RecoveryOutcomeType.REATTEMPT_SCHEDULED);

    const dup = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_sched",
      brandId: "b1",
      shipmentId: "s1",
      outcomeType: RecoveryOutcomeType.REATTEMPT_SCHEDULED,
      verificationStatus: OutcomeVerificationStatus.VERIFIED,
      provenance: DataProvenance.OBSERVED,
      sourceSystem: "TMS_SANDBOX",
      occurredAt: t0,
    });
    expect(dup.status).toBe("DUPLICATE");

    const deliv = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_deliv",
      brandId: "b1",
      shipmentId: "s1",
      outcomeType: RecoveryOutcomeType.DELIVERED,
      verificationStatus: OutcomeVerificationStatus.VERIFIED,
      provenance: DataProvenance.OBSERVED,
      sourceSystem: "TMS_WEBHOOK",
      occurredAt: new Date("2026-12-24T14:00:00Z"),
    });
    expect(deliv.status).toBe("ACCEPTED");
    expect(deliv.state?.deliveredConfirmed).toBe(true);

    const conflict = await svc.ingestOutcomeEvent({
      idempotencyKey: "k_rto_conflict",
      brandId: "b1",
      shipmentId: "s1",
      outcomeType: RecoveryOutcomeType.RTO,
      verificationStatus: OutcomeVerificationStatus.VERIFIED,
      provenance: DataProvenance.OBSERVED,
      sourceSystem: "TMS_WEBHOOK",
      occurredAt: new Date("2026-12-24T15:00:00Z"),
    });
    expect(conflict.status).toBe("CONFLICT");
    expect(conflict.state?.hasConflict).toBe(true);
    expect(conflict.state?.verificationStatus).toBe(OutcomeVerificationStatus.CONFLICTING);
    // Original history preserved
    expect(store.history).toHaveLength(3);

    const fallback = await svc.predictRecoverySafely({
      target: "DELIVERED_AFTER_ACTION",
      brand: "MockBrand",
      reasonCode: "ADDRESS_ISSUE",
      paymentMode: "COD",
      codAmount: 500,
      attemptNo: 1,
      city: "Mumbai",
      pincode: "400001",
    });
    expect(fallback.readinessStatus).toBe("NOT_READY");
    expect(fallback.score).toBeNull();
  });

  it("Phase 5: enforces deterministic action eligibility, zero reward on silence, and shadow-mode isolation", async () => {
    const eligibility = evaluateActionEligibility({
      reasonCode: NdrReasonCode.ADDRESS_ISSUE,
      paymentMode: PaymentMode.PREPAID,
      attemptNo: 1,
      optedOut: false,
      allowedTmsOperations: [
        ShipmentOperationType.SCHEDULE_REATTEMPT,
        ShipmentOperationType.SWITCH_PAYMENT_MODE,
      ],
    });
    expect(eligibility.eligibleActions).toContain(RecoveryActionCode.OFFER_REATTEMPT);
    expect(eligibility.eligibleActions).not.toContain(RecoveryActionCode.REQUEST_ADDRESS_CONFIRMATION);
    expect(eligibility.eligibleActions).not.toContain(RecoveryActionCode.REQUEST_PREPAID_CONFIRMATION);
    expect(eligibility.exclusions).toEqual(
      expect.arrayContaining([
        { action: RecoveryActionCode.REQUEST_ADDRESS_CONFIRMATION, reason: "BRAND_DISALLOWS_UPDATE_ADDRESS" },
        { action: RecoveryActionCode.REQUEST_PREPAID_CONFIRMATION, reason: "ALREADY_PREPAID" },
      ])
    );

    const silentReward = computeRewardComponents({
      customerSilent: true,
      customerEngaged: false,
      actionAccepted: false,
    });
    expect(silentReward.rewardStatus).toBe(RewardStatus.NOT_APPLICABLE_SILENCE);
    expect(silentReward.totalReward).toBe(0);

    const scheduledOnlyReward = computeRewardComponents({
      customerSilent: false,
      customerEngaged: true,
      actionAccepted: true,
      verifiedOutcome: RecoveryOutcomeType.REATTEMPT_SCHEDULED,
    });
    expect(scheduledOnlyReward.rewardStatus).toBe(RewardStatus.PENDING);
    expect(scheduledOnlyReward.deliveryReward).toBe(0);
    expect(scheduledOnlyReward.totalReward).toBe(0);

    // Shadow mode remains isolated even when ML service returns 503
    const mlFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response("down", { status: 503 }));
    const mlClient = new MlClient({ baseUrl: "http://127.0.0.1:8001", fetchImpl: mlFetch });
    const sink = new InMemoryDecisionLogSink();
    const shadowSvc = new DecisionShadowService(sink, mlClient);

    const log = await shadowSvc.evaluateAndLogShadowDecision({
      brandId: "b1",
      shipmentId: "s1",
      policyInput: {
        reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        paymentMode: PaymentMode.COD,
        attemptNo: 1,
        optedOut: false,
        allowedTmsOperations: [
        ShipmentOperationType.SCHEDULE_REATTEMPT,
        ShipmentOperationType.SWITCH_PAYMENT_MODE,
      ],
      },
      context: {
        context_version: "v1",
        brand_id: "b1",
        ndr_reason: "CUSTOMER_NOT_REACHABLE",
        payment_mode: "COD",
        attempt_no: 1,
        customer_engaged: false,
        pincode_prefix2: "40",
        city: "Mumbai",
        hour_ist: 12,
        dow_ist: 2,
        previous_actions: [],
        verified_delivered_history_count: 0,
        verified_rto_history_count: 0,
      },
      authoritativeAction: RecoveryActionCode.OFFER_REATTEMPT,
      selectionReason: "deterministic_rule",
    });

    expect(log.authoritativeAction).toBe(RecoveryActionCode.OFFER_REATTEMPT);
    expect(log.shadowReadinessStatus).toBe("NOT_READY");
    expect(sink.logs).toHaveLength(1);
  });

  it("Phase 6: enforces Sunday/holiday exclusion, UNKNOWN capacity handling, and safe idempotent booking", async () => {
    const sched = new SchedulingService();
    const rec = await sched.recommendSchedule({
      brandId: "b1",
      pincode: "400001",
      pincodeServiceable: true,
      referenceDateIst: "2026-12-26", // Saturday
      preferredDateIst: "2026-12-28", // Monday
      preferredSlot: "MORNING",
      holidaysIst: ["2026-12-29"],
      maxWindowDays: 3,
    });

    expect(rec.rankingMode).toBe("DETERMINISTIC_PREFERENCE_ONLY");
    expect(rec.requiresCustomerConfirmation).toBe(true);
    expect(rec.requiresTmsValidation).toBe(true);
    expect(rec.recommendedCandidate?.serviceDateIst).toBe("2026-12-28");
    expect(rec.recommendedCandidate?.availabilityStatus).toBe("NEEDS_TMS_VALIDATION");

    const sundaySlots = rec.candidates.filter((c) => c.serviceDateIst === "2026-12-27");
    expect(sundaySlots.every((c) => c.availabilityStatus === "SUNDAY_EXCLUDED")).toBe(true);
    expect(rec.candidates.some((c) => c.availabilityStatus === "AVAILABLE")).toBe(false);

    // Booking requires customer confirmation + TMS validation + idempotency
    expect(
      sched.confirmBookingSafely({
        brandId: "b1",
        shipmentId: "s1",
        pincode: "400001",
        serviceDateIst: "2026-12-27",
        slot: DeliverySlot.MORNING,
        idempotencyKey: "b_sun",
        customerConfirmed: true,
        tmsValidated: true,
      }).status
    ).toBe("REJECTED");

    expect(
      sched.confirmBookingSafely({
        brandId: "b1",
        shipmentId: "s1",
        pincode: "400001",
        serviceDateIst: "2026-12-28",
        slot: DeliverySlot.MORNING,
        idempotencyKey: "b_noconf",
        customerConfirmed: false,
        tmsValidated: true,
      }).status
    ).toBe("REJECTED");

    expect(
      sched.confirmBookingSafely({
        brandId: "b1",
        shipmentId: "s1",
        pincode: "400001",
        serviceDateIst: "2026-12-28",
        slot: DeliverySlot.MORNING,
        idempotencyKey: "b_notms",
        customerConfirmed: true,
        tmsValidated: false,
      }).status
    ).toBe("REJECTED");

    const ok1 = sched.confirmBookingSafely({
      brandId: "b1",
      shipmentId: "s1",
      pincode: "400001",
      serviceDateIst: "2026-12-28",
      slot: DeliverySlot.MORNING,
      idempotencyKey: "b_ok",
      customerConfirmed: true,
      tmsValidated: true,
    });
    expect(ok1.status).toBe("CONFIRMED");

    const dup = sched.confirmBookingSafely({
      brandId: "b1",
      shipmentId: "s1",
      pincode: "400001",
      serviceDateIst: "2026-12-28",
      slot: DeliverySlot.MORNING,
      idempotencyKey: "b_ok",
      customerConfirmed: true,
      tmsValidated: true,
    });
    expect(dup.status).toBe("DUPLICATE");
  });

  it("Ops intelligence endpoints enforce operator auth and brand scope", async () => {
    const secret = "ops-intelligence-test-secret-123456";
    const directory: OpsOperatorRecord[] = [
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
    ];
    const token = issueOpsSessionToken(
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
      secret,
      3600
    );

    const app = createApp({
      ops: {
        opsAuthSecret: secret,
        operatorDirectory: directory,
        nodeEnv: "test",
        intelligence: {
          schedulingService: new SchedulingService(),
        },
      },
    });

    const unauth = await request(app).get("/api/ops/intelligence/diagnostics");
    expect(unauth.status).toBe(401);

    const diag = await request(app)
      .get("/api/ops/intelligence/diagnostics")
      .set("Authorization", `Bearer ${token}`);
    expect(diag.status).toBe(200);
    expect(diag.body.data.shadowModeEnforced).toBe(true);

    const crossBrand = await request(app)
      .post("/api/ops/intelligence/schedule/recommend")
      .set("Authorization", `Bearer ${token}`)
      .send({ brandId: "brand_b", pincode: "400001" });
    expect(crossBrand.status).toBe(403);

    const validSched = await request(app)
      .post("/api/ops/intelligence/schedule/recommend")
      .set("Authorization", `Bearer ${token}`)
      .send({ brandId: "brand_a", pincode: "400001", referenceDateIst: "2026-12-26" });
    expect(validSched.status).toBe(200);
    expect(validSched.body.data.recommendation.rankingMode).toBe("DETERMINISTIC_PREFERENCE_ONLY");
  });

  it("Phase 4 TMS outcome collector maps timeline idempotently and never treats REATTEMPT_SCHEDULED as DELIVERED", async () => {
    const store = new InMemoryOutcomePersistenceAdapter();
    const outcomeSvc = new RecoveryOutcomeService(store);
    const mockTmsClient = {
      getShipment: vi.fn().mockResolvedValue({
        awb: "AWB-1",
        status: "REATTEMPT_SCHEDULED",
        timeline: [
          { at: "2026-12-24T09:00:00Z", event: "DELIVERY_FAILED" },
          { at: "2026-12-24T10:00:00Z", event: "REATTEMPT_SCHEDULED" },
        ],
      }),
    } as unknown as TmsClient;

    const collector = new TmsOutcomeCollectorService(mockTmsClient, outcomeSvc);
    const creds = { tenantKeyId: "t1", apiKey: "secret-key" };
    const s1 = await collector.syncShipmentOutcomes(creds, [
      { brandId: "b1", shipmentId: "ship_1", awb: "AWB-1" },
    ]);
    expect(s1.accepted).toBe(2);

    const state = await store.getShipmentState("ship_1");
    expect(state?.deliveredConfirmed).toBe(false);
    expect(state?.reattemptScheduled).toBe(true);

    // Re-running is idempotent
    const s2 = await collector.syncShipmentOutcomes(creds, [
      { brandId: "b1", shipmentId: "ship_1", awb: "AWB-1" },
    ]);
    expect(s2.duplicates).toBe(2);
    expect(s2.accepted).toBe(0);
  });

  it("Phase 5 delayed outcome attribution prevents double-counting and handles overrides & RTO", async () => {
    const sink = new InMemoryDecisionLogSink();
    const shadowSvc = new DecisionShadowService(sink);
    const dec = await shadowSvc.evaluateAndLogShadowDecision({
      decisionId: "dec_attr_1",
      brandId: "b1",
      shipmentId: "s1",
      policyInput: {
        reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        paymentMode: PaymentMode.COD,
        attemptNo: 1,
        optedOut: false,
        allowedTmsOperations: [ShipmentOperationType.SCHEDULE_REATTEMPT],
      },
      context: {
        context_version: "v1",
        brand_id: "b1",
        ndr_reason: "CUSTOMER_NOT_REACHABLE",
        payment_mode: "COD",
        attempt_no: 1,
        customer_engaged: true,
        pincode_prefix2: "40",
        city: "Mumbai",
        hour_ist: 12,
        dow_ist: 2,
        previous_actions: [],
        verified_delivered_history_count: 0,
        verified_rto_history_count: 0,
      },
      authoritativeAction: RecoveryActionCode.OFFER_REATTEMPT,
      selectionReason: "deterministic_rule",
    });

    await shadowSvc.recordActionExecution({
      decisionId: dec.decisionId,
      executedAction: RecoveryActionCode.HUMAN_REVIEW,
      executionStatus: "OVERRIDDEN",
      humanOverridden: true,
      overrideReason: "Specialist escalated",
    });

    // Pending outcome -> no reward attributed yet
    const pending = await shadowSvc.attributeDelayedOutcomeReward({
      decisionId: dec.decisionId,
      rewardInput: { verifiedOutcome: RecoveryOutcomeType.REATTEMPT_SCHEDULED },
    });
    expect(pending.status).toBe("PENDING_OUTCOME");

    // Delayed DELIVERED outcome with human override (0 penalty under reward-v3) -> 1.0
    const attr1 = await shadowSvc.attributeDelayedOutcomeReward({
      decisionId: dec.decisionId,
      outcomeEventId: "ev_1",
      rewardInput: { verifiedOutcome: RecoveryOutcomeType.DELIVERED },
    });
    expect(attr1.status).toBe("ATTRIBUTED");
    expect(attr1.reward?.totalReward).toBe(1.0);

    // Duplicate attribution prevented
    const attr2 = await shadowSvc.attributeDelayedOutcomeReward({
      decisionId: dec.decisionId,
      outcomeEventId: "ev_1",
      rewardInput: { verifiedOutcome: RecoveryOutcomeType.DELIVERED },
    });
    expect(attr2.status).toBe("DUPLICATE");
  });

  it("Phase 7 OperatorIntelligenceService and /api/ops/intelligence/overview enforce auth, brand scope, and empty/NOT_READY states", async () => {
    const secret = "ops-intel-overview-secret-123456";
    const directory: OpsOperatorRecord[] = [
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
    ];
    const token = issueOpsSessionToken(
      { operatorId: "op1", displayName: "Ops 1", allowedBrandIds: ["brand_a"] },
      secret,
      3600
    );

    const intelSvc = new OperatorIntelligenceService(null);
    const app = createApp({
      ops: {
        opsAuthSecret: secret,
        operatorDirectory: directory,
        nodeEnv: "test",
        intelligence: {
          operatorIntelligenceService: intelSvc,
        },
      },
    });

    const unauth = await request(app).get("/api/ops/intelligence/overview");
    expect(unauth.status).toBe(401);

    const crossBrand = await request(app)
      .get("/api/ops/intelligence/overview?brandId=brand_b")
      .set("Authorization", `Bearer ${token}`);
    expect(crossBrand.status).toBe(403);

    const ok = await request(app)
      .get("/api/ops/intelligence/overview?brandId=brand_a&page=1&pageSize=10")
      .set("Authorization", `Bearer ${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.overview.recoveryIntelligence.readinessStatus).toBe("NOT_READY");
    expect(ok.body.data.overview.decisionIntelligence.banditReadinessStatus).toBe("NOT_READY");
    expect(ok.body.data.overview.schedulingIntelligence.rankingMode).toBe(
      "DETERMINISTIC_PREFERENCE_ONLY"
    );
    expect(ok.body.data.overview.explainabilityLog.items).toEqual([]);
    // ML service unavailable -> simulation & deployment NOT_READY, operational PENDING_EXTERNAL_DATA
    expect(ok.body.data.overview.readinessDimensions.recoveryPrediction.simulation_status).toBe("NOT_READY");
    expect(ok.body.data.overview.readinessDimensions.recoveryPrediction.deployment_engineering_status).toBe("NOT_READY");
    expect(ok.body.data.overview.readinessDimensions.recoveryPrediction.operational_promotion_status).toBe("PENDING_EXTERNAL_DATA");
    expect(ok.body.data.overview.readinessDimensions.recoveryPrediction.blockers[0]).toContain("unavailable");
  });

  it("OperatorIntelligenceService propagates 3-dimension readiness when ML service returns readiness_v2", async () => {
    const mockMl = {
      getReadinessDiagnostics: vi.fn().mockResolvedValue({
        readiness_v2: {
          recovery_prediction: {
            simulation_status: "READY",
            deployment_engineering_status: "READY",
            operational_promotion_status: "PENDING_EXTERNAL_DATA",
            simulation_checks: { training_succeeded: true },
            deployment_checks: { env_driven_config: true },
            operational_checks: { observed_outcomes_minimum_met: false },
            blockers: ["Operational promotion pending external carrier data: 0/200."],
            warnings: [],
            model_version: "exp-recovery-sim-v2-seed42",
            dataset_provenance: "SIMULATED",
            evaluated_at: "2026-12-27T00:00:00Z",
          },
          linucb_bandit: {
            simulation_status: "ACTIVE",
            deployment_engineering_status: "READY",
            operational_promotion_status: "PENDING_EXTERNAL_DATA",
            simulation_checks: { initialized: true },
            deployment_checks: { env_driven_config: true },
            operational_checks: { beats_or_matches_deterministic_baseline: false },
            blockers: ["Operational promotion pending external evidence: 0/100."],
            warnings: ["Deterministic baseline currently outperforms LinUCB."],
            model_version: "linucb-sim-v2",
            dataset_provenance: "SIMULATED",
            evaluated_at: "2026-12-27T00:00:00Z",
          },
        },
      }),
    } as unknown as import("../src/modules/ml").MlClient;

    const svc = new OperatorIntelligenceService(null, mockMl);
    const overview = await svc.getIntelligenceOverview({ brandIds: null, page: 1, pageSize: 10 });
    expect(overview.readinessDimensions.recoveryPrediction.simulation_status).toBe("READY");
    expect(overview.readinessDimensions.recoveryPrediction.deployment_checks.ml_service_reachable).toBe(true);
    expect(overview.readinessDimensions.recoveryPrediction.deployment_checks.api_integration_ready).toBe(true);
    expect(overview.readinessDimensions.recoveryPrediction.deployment_checks.prisma_persistence_configured).toBe(false);
    expect(overview.readinessDimensions.recoveryPrediction.operational_promotion_status).toBe("PENDING_EXTERNAL_DATA");
    expect(overview.readinessDimensions.linucbBandit.simulation_status).toBe("ACTIVE");
    expect(overview.readinessDimensions.linucbBandit.deployment_checks.ml_service_reachable).toBe(true);
    expect(overview.readinessDimensions.linucbBandit.operational_promotion_status).toBe("PENDING_EXTERNAL_DATA");
  });
});
