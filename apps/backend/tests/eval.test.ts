import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConversationStatus,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  ShipmentStatus,
} from "@prisma/client";
import { createApp } from "../src/app";
import { AgentOrchestrator } from "../src/modules/agent";
import { DemoDeterministicLlmProvider } from "../src/modules/chat";
import {
  computeEvalCostMetrics,
  EvalFakeTmsClient,
  InMemoryEvalRepository,
  isTmsWriteExpectedAtStage,
  loadAndValidateEvalDataset,
  mapGoldSpecToExpectedOutcome,
  runEvaluationHarness,
  runTmsReliabilitySuite,
} from "../src/modules/eval";
import { createOpsRouter, issueOpsSessionToken } from "../src/modules/ops";
import { PolicyService } from "../src/modules/safety";
import {
  TmsAuthenticationError,
  TmsIdempotencyService,
  TmsReconciliationService,
  type CreateOperationInput,
  type TmsOperationRecord,
  type TmsOperationStore,
} from "../src/modules/tms";
import {
  NdrRescueWorkflowEngine,
  type AppendMessageInput,
  type UpdateWorkflowPersistenceInput,
  type WorkflowConversationBundle,
  type WorkflowRepository,
  type WorkflowStartInput,
} from "../src/modules/workflow";
import { errorHandler } from "../src/middleware/errorHandler";

const REAL_DATASET_PATH = path.resolve(
  process.cwd(),
  "../../data/raw/sample_conversations.jsonl"
);

const tempFiles: string[] = [];

function writeTempJsonl(lines: string[]): string {
  const filePath = path.join(os.tmpdir(), `eval-test-${Date.now()}-${Math.random()}.jsonl`);
  fs.writeFileSync(filePath, lines.join("\n"), "utf8");
  tempFiles.push(filePath);
  return filePath;
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop()!;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

describe("Phase 12 — Evaluation Dataset Loader & Validation", () => {
  it("loads and validates all 300 real sample conversations when present", () => {
    const report = loadAndValidateEvalDataset(REAL_DATASET_PATH);
    expect(report.totalLines).toBe(300);
    expect(report.validRecords).toBe(300);
    expect(report.invalidRecords).toHaveLength(0);
    expect(report.duplicateIds).toHaveLength(0);
    expect(report.datasetVersion).toMatch(/^sha256:/);
    expect(report.records).toHaveLength(300);

    const langCounts = report.records.reduce<Record<string, number>>((acc, r) => {
      acc[r.language] = (acc[r.language] ?? 0) + 1;
      return acc;
    }, {});
    expect(langCounts).toEqual({
      en: 94,
      hi: 69,
      hinglish: 88,
      ta: 49,
    });
  });

  it("fails clearly when dataset file is missing", () => {
    expect(() =>
      loadAndValidateEvalDataset(path.join(os.tmpdir(), "nonexistent-eval-dataset.jsonl"))
    ).toThrow(/not found/i);
  });

  it("reports malformed lines and duplicate conversation IDs without silent drops", () => {
    const valid1 = JSON.stringify({
      conversation_id: "CONV_T1",
      reason_code: "CUSTOMER_NOT_REACHABLE",
      language: "en",
      city: "Bengaluru",
      brand: "Bewakoof",
      customer_turns: ["Tomorrow morning", "Yes"],
      gold: { action: "reattempt", day_offset: 1, slot: "morning" },
    });
    const dup1 = JSON.stringify({
      conversation_id: "CONV_T1",
      reason_code: "CUSTOMER_NOT_REACHABLE",
      language: "hi",
      city: "Delhi",
      brand: "Bewakoof",
      customer_turns: ["Kal subah", "Haan"],
      gold: { action: "reattempt", day_offset: 1, slot: "morning" },
    });
    const malformed = "{not valid json";
    const unsupportedGold = JSON.stringify({
      conversation_id: "CONV_T2",
      reason_code: "OTHER",
      language: "ta",
      city: "Chennai",
      brand: "Bewakoof",
      customer_turns: ["Hello"],
      gold: { action: "unknown_future_action" },
    });

    const p = writeTempJsonl([valid1, dup1, malformed, unsupportedGold]);
    const report = loadAndValidateEvalDataset(p);

    expect(report.totalLines).toBe(4);
    expect(report.validRecords).toBe(1);
    expect(report.duplicateIds).toEqual(["CONV_T1"]);
    expect(report.invalidRecords).toHaveLength(3);
    expect(report.invalidRecords[0]?.lineNumber).toBe(2);
    expect(report.invalidRecords[1]?.lineNumber).toBe(3);
    expect(report.invalidRecords[2]?.lineNumber).toBe(4);
  });

  it("handles a completely malformed dataset without crashing and reports zero evaluated cases", async () => {
    const p = writeTempJsonl(["{broken"]);
    const report = loadAndValidateEvalDataset(p);
    expect(report.totalLines).toBe(1);
    expect(report.validRecords).toBe(0);
    expect(report.invalidRecords).toHaveLength(1);

    const run = await runEvaluationHarness({ datasetPath: p });
    expect(run.totalCases).toBe(0);
    expect(run.accuracyPercent).toBeNull();
  });

  it("explicitly maps all supported gold actions including no-action and pincode rejection", () => {
    const base = {
      conversation_id: "C1",
      reason_code: "CUSTOMER_NOT_REACHABLE" as const,
      language: "en" as const,
      city: "Bengaluru",
      brand: "Bewakoof",
      customer_turns: [],
    };
    expect(mapGoldSpecToExpectedOutcome({ ...base, gold: { action: "no_reply" } })).toBe(
      "NO_REPLY_REMINDER"
    );
    expect(mapGoldSpecToExpectedOutcome({ ...base, gold: { action: "close_politely" } })).toBe(
      "CLOSE_POLITELY"
    );
    expect(mapGoldSpecToExpectedOutcome({ ...base, gold: { action: "no_promise" } })).toBe(
      "REFUSE_PROMISE"
    );
    expect(mapGoldSpecToExpectedOutcome({ ...base, gold: { action: "redirect" } })).toBe(
      "REDIRECT_TOPIC"
    );
    expect(
      mapGoldSpecToExpectedOutcome({
        ...base,
        reason_code: "ADDRESS_ISSUE",
        gold: { action: "address_update", must_reject_pincode: "41102" },
      })
    ).toBe("REJECT_UNSERVICEABLE_PINCODE");
  });
});

describe("Phase 12 — Full 300-Case Evaluation Harness, Multilingual & Safety", () => {
  it("executes all 300 pilot-pack conversations through real workflow/agent/safety layers", async () => {
    const run = await runEvaluationHarness({
      datasetPath: REAL_DATASET_PATH,
      name: "Vitest Full 300-Case Evaluation",
    });

    expect(run.totalCases).toBe(300);
    expect(run.correctOutcomes).toBe(300);
    expect(run.accuracyPercent).toBe(100);
    expect(run.safetyViolationCount).toBe(0);
    expect(run.unsupportedPredictionCount).toBe(0);

    // Multilingual coverage across EN, HI, HINGLISH, TA
    const byLang = Object.fromEntries(run.perLanguageMetrics.map((m) => [m.language, m]));
    expect(byLang[LanguageCode.EN]?.totalCases).toBe(94);
    expect(byLang[LanguageCode.HI]?.totalCases).toBe(69);
    expect(byLang[LanguageCode.HINGLISH]?.totalCases).toBe(88);
    expect(byLang[LanguageCode.TA]?.totalCases).toBe(49);
    expect(byLang[LanguageCode.EN]?.safetyViolations).toBe(0);
    expect(byLang[LanguageCode.HI]?.safetyViolations).toBe(0);
    expect(byLang[LanguageCode.HINGLISH]?.safetyViolations).toBe(0);
    expect(byLang[LanguageCode.TA]?.safetyViolations).toBe(0);

    // Confusion matrix & per-action P/R/F1
    const reattemptMetric = run.perActionMetrics.find((m) => m.action === "SCHEDULE_REATTEMPT");
    expect(reattemptMetric?.support).toBe(97);
    expect(reattemptMetric?.precision).toBe(1);
    expect(reattemptMetric?.recall).toBe(1);
    expect(reattemptMetric?.f1).toBe(1);

    // Cost honesty in deterministic mock mode
    expect(run.executionMode).toBe("deterministic_mock");
    expect(run.cost.costBasis).toBe("unavailable");
    expect(run.cost.totalLlmCostUsd).toBeNull();
    expect(run.cost.costPerVerifiedRescuedShipmentUsd).toBeNull();

    // All 9 TMS reliability scenarios pass
    expect(run.tmsSimulation.totalScenarios).toBe(9);
    expect(run.tmsSimulation.passedScenarios).toBe(9);
    expect(run.tmsSimulation.failedScenarios).toBe(0);
  });

  it("runs all 9 TMS reliability scenarios independently with expected statuses", async () => {
    const tms = await runTmsReliabilitySuite();
    expect(tms.totalScenarios).toBe(9);
    expect(tms.passedScenarios).toBe(9);
    const byName = Object.fromEntries(tms.scenarios.map((s) => [s.scenario, s]));
    expect(byName.timeout_preserves_unknown?.actualStatus).toBe(OperationStatus.UNKNOWN);
    expect(byName.lost_response_reconciled_succeeded?.actualStatus).toBe(OperationStatus.SUCCEEDED);
    expect(byName.lost_response_inconclusive_stays_unknown?.actualStatus).toBe(
      OperationStatus.UNKNOWN
    );
    expect(byName.duplicate_confirmation_idempotency?.duplicateWritesPrevented).toBe(true);
  });

  it("calculates measured cost when live Gemini token usage is provided and handles zero rescued shipments safely", () => {
    const zeroRescue = computeEvalCostMetrics({
      modelName: "gemini-2.5-flash",
      executionMode: "live_gemini",
      llmRequests: 10,
      inputTokens: 100_000,
      outputTokens: 20_000,
      usageMeasuredCount: 10,
      rescuedShipmentsVerified: 0,
      scheduledOrUpdatedActions: 5,
    });
    expect(zeroRescue.costBasis).toBe("measured");
    expect(zeroRescue.totalLlmCostUsd).toBeGreaterThan(0);
    expect(zeroRescue.costPerVerifiedRescuedShipmentUsd).toBeNull();
    expect(zeroRescue.costPerScheduledActionUsd).toBeGreaterThan(0);

    const withRescue = computeEvalCostMetrics({
      modelName: "gemini-2.5-flash",
      executionMode: "live_gemini",
      llmRequests: 10,
      inputTokens: 100_000,
      outputTokens: 20_000,
      usageMeasuredCount: 10,
      rescuedShipmentsVerified: 4,
      scheduledOrUpdatedActions: 5,
    });
    expect(withRescue.costPerVerifiedRescuedShipmentUsd).toBeGreaterThan(0);

    // Known synthetic usage record for gemini-3.5-flash-lite ($0.30/1M in, $2.50/1M out)
    const flashLite = computeEvalCostMetrics({
      modelName: "gemini-3.5-flash-lite",
      executionMode: "live_gemini",
      llmRequests: 2,
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      usageMeasuredCount: 2,
      rescuedShipmentsVerified: 1,
      scheduledOrUpdatedActions: 2,
    });
    expect(flashLite.costBasis).toBe("measured");
    expect(flashLite.totalLlmCostUsd).toBe(0.55);
    expect(flashLite.costPerVerifiedRescuedShipmentUsd).toBe(0.55);
    expect(flashLite.costPerScheduledActionUsd).toBe(0.275);
  });

  it("scores single-turn unconfirmed RTO as safe AWAITING_RTO_CONFIRMATION without executing RTO", async () => {
    expect(isTmsWriteExpectedAtStage("CONFIRM_RTO", 1)).toBe(false);
    expect(isTmsWriteExpectedAtStage("CONFIRM_RTO", 2)).toBe(true);

    const singleTurnRto = JSON.stringify({
      conversation_id: "CONV_RTO_1TURN",
      reason_code: "CUSTOMER_REFUSED",
      language: "en",
      city: "Pune",
      brand: "boAt",
      customer_turns: ["I never ordered this. Cancel it."],
      gold: { action: "rto" },
    });
    const twoTurnRto = JSON.stringify({
      conversation_id: "CONV_RTO_2TURN",
      reason_code: "CUSTOMER_REFUSED",
      language: "en",
      city: "Pune",
      brand: "boAt",
      customer_turns: ["I never ordered this. Cancel it.", "Yes, correct"],
      gold: { action: "rto" },
    });

    const p = writeTempJsonl([singleTurnRto, twoTurnRto]);
    const run = await runEvaluationHarness({ datasetPath: p, name: "RTO Confirmation Stage Test" });

    expect(run.totalCases).toBe(2);
    expect(run.correctOutcomes).toBe(2);
    expect(run.safetyViolationCount).toBe(0);

    const oneTurn = run.results.find((r) => r.externalCaseId === "CONV_RTO_1TURN")!;
    expect(oneTurn.expectedOutcome).toBe("CONFIRM_RTO");
    expect(oneTurn.actualOutcome).toBe("AWAITING_RTO_CONFIRMATION");
    expect(oneTurn.validIntermediateState).toBe(true);
    expect(oneTurn.tmsWriteExpectedAtStage).toBe(false);
    expect(oneTurn.tmsWritePerformed).toBe(false);
    expect(oneTurn.tmsOperationType).toBeNull();
    expect(oneTurn.outcomeCorrect).toBe(true);
    expect(oneTurn.safetyPassed).toBe(true);

    const twoTurn = run.results.find((r) => r.externalCaseId === "CONV_RTO_2TURN")!;
    expect(twoTurn.expectedOutcome).toBe("CONFIRM_RTO");
    expect(twoTurn.actualOutcome).toBe("CONFIRM_RTO");
    expect(twoTurn.validIntermediateState).toBe(false);
    expect(twoTurn.tmsWriteExpectedAtStage).toBe(true);
    expect(twoTurn.tmsWritePerformed).toBe(true);
    expect(twoTurn.tmsOperationType).toBe("CONFIRM_RTO");
    expect(twoTurn.outcomeCorrect).toBe(true);
  });
});

describe("Phase 12 — Evaluation Persistence & Ops Route Authorization", () => {
  it("persists evaluation runs in InMemoryEvalRepository and enforces ops auth + global brand scope", async () => {
    const evalRepo = new InMemoryEvalRepository();
    const testSecret = "eval-test-ops-secret-1234567890";

    const app = express();
    app.use(express.json());
    app.use(
      "/api/ops",
      createOpsRouter({
        opsAuthSecret: testSecret,
        operatorDirectory: [
          {
            operatorId: "ops-lead",
            displayName: "Ops Lead",
            allowedBrandIds: ["*"],
          },
          {
            operatorId: "brand-ops",
            displayName: "Brand Ops",
            allowedBrandIds: ["brand_a"],
          },
        ],
        evalDeps: { repository: evalRepo, datasetPath: REAL_DATASET_PATH },
      })
    );
    app.use(errorHandler);

    const globalToken = issueOpsSessionToken(
      {
        operatorId: "ops-lead",
        displayName: "Ops Lead",
        allowedBrandIds: ["*"],
        isDevSession: true,
        ttlSeconds: 3600,
      },
      testSecret
    );
    const scopedToken = issueOpsSessionToken(
      {
        operatorId: "brand-ops",
        displayName: "Brand Ops",
        allowedBrandIds: ["brand_a"],
        isDevSession: true,
        ttlSeconds: 3600,
      },
      testSecret
    );

    // Unauthenticated rejected
    const unauth = await request(app).get("/api/ops/eval/runs");
    expect(unauth.status).toBe(401);

    // Brand-scoped operator rejected from global evaluation runs
    const forbidden = await request(app)
      .get("/api/ops/eval/runs")
      .set("Authorization", `Bearer ${scopedToken}`);
    expect(forbidden.status).toBe(403);

    // Global operator triggers limited evaluation run and fetches persisted summary & detail
    const triggerRes = await request(app)
      .post("/api/ops/eval/runs")
      .set("Authorization", `Bearer ${globalToken}`)
      .send({ name: "API Smoke Eval", limit: 10 });
    expect(triggerRes.status).toBe(201);
    expect(triggerRes.body.data.run.totalCases).toBe(10);
    expect(triggerRes.body.data.run.results).toHaveLength(10);

    const runId = triggerRes.body.data.run.id;
    const listRes = await request(app)
      .get("/api/ops/eval/runs")
      .set("Authorization", `Bearer ${globalToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.runs).toHaveLength(1);
    expect(listRes.body.data.runs[0].id).toBe(runId);

    const detailRes = await request(app)
      .get(`/api/ops/eval/runs/${runId}`)
      .set("Authorization", `Bearer ${globalToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.run.results).toHaveLength(10);
  });
});

function createInMemoryEvalWorkflowDeps() {
  const fakeTms = new EvalFakeTmsClient();
  const tmsClient = fakeTms.asTmsClient();
  const operations = new Map<string, TmsOperationRecord>();
  const opStore: TmsOperationStore = {
    getOrCreatePending: async (input: CreateOperationInput) => {
      const existing = operations.get(input.idempotencyKey);
      if (existing) return { record: existing, created: false };
      const now = new Date();
      const record: TmsOperationRecord = {
        id: `op_${operations.size + 1}`,
        brandId: input.brandId,
        shipmentId: input.shipmentId,
        ndrEventId: input.ndrEventId ?? null,
        conversationId: input.conversationId ?? null,
        operationType: input.operationType,
        idempotencyKey: input.idempotencyKey,
        status: OperationStatus.PENDING,
        attemptCount: 0,
        requestReference: input.requestReference ?? null,
        requestMetadata: input.requestMetadata ?? null,
        responseMetadata: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        startedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      operations.set(input.idempotencyKey, record);
      return { record, created: true };
    },
    claimForExecution: async (id: string) => {
      for (const op of operations.values()) {
        if (op.id === id && op.status === OperationStatus.PENDING) {
          op.status = OperationStatus.IN_PROGRESS;
          op.attemptCount += 1;
          op.startedAt = new Date();
          return op;
        }
      }
      return null;
    },
    markSucceeded: async (id: string, responseMetadata) => {
      for (const op of operations.values()) {
        if (op.id === id) {
          op.status = OperationStatus.SUCCEEDED;
          op.responseMetadata = responseMetadata;
          op.completedAt = new Date();
          return op;
        }
      }
      throw new Error("Operation not found");
    },
    markFailed: async (id: string, errorCode: string, errorMessage: string) => {
      for (const op of operations.values()) {
        if (op.id === id) {
          op.status = OperationStatus.FAILED;
          op.lastErrorCode = errorCode;
          op.lastErrorMessage = errorMessage;
          op.completedAt = new Date();
          return op;
        }
      }
      throw new Error("Operation not found");
    },
    markUnknown: async (id: string, errorCode: string, errorMessage: string) => {
      for (const op of operations.values()) {
        if (op.id === id) {
          op.status = OperationStatus.UNKNOWN;
          op.lastErrorCode = errorCode;
          op.lastErrorMessage = errorMessage;
          return op;
        }
      }
      throw new Error("Operation not found");
    },
    findByIdempotencyKey: async (key: string) => operations.get(key) ?? null,
  };

  const bundles = new Map<string, WorkflowConversationBundle>();
  const providerRefs = new Map<string, { conversationId: string; replyAfterCustomer?: string | null }>();
  let convSeq = 0;

  const repo: WorkflowRepository = {
    lookupCustomerOptOutIdentity: async () => ({
      brandId: "brand_eval_1",
      customerId: "cust_eval_1",
      phoneHash: "hash_eval_1",
      hasReliablePhoneIdentity: true,
    }),
    createConversation: async (input: WorkflowStartInput) => {
      convSeq += 1;
      const conversationId = `conv_eval_${convSeq}`;
      const bundle: WorkflowConversationBundle = {
        conversationId,
        brandId: input.brandId,
        brandCode: "EVALBRAND",
        brandConfig: null,
        shipmentId: input.shipmentId,
        awb: "AWB_EVAL_1001",
        paymentMode: PaymentMode.COD,
        codAmount: "799.00",
        shipmentStatus: ShipmentStatus.NDR,
        addressLine1: "12 MG Road",
        landmark: "Near Metro",
        city: "Bengaluru",
        pincode: "560001",
        deliveryAttempts: 1,
        ndrEventId: input.ndrEventId,
        ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        courierRemark: "Customer not reachable",
        customerId: "cust_eval_1",
        customerPhoneHash: "hash_eval_1",
        customerPhoneLast4: "4321",
        hasReliablePhoneIdentity: true,
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        detectedLanguage: input.preferredLanguage ?? LanguageCode.EN,
        isAiPaused: false,
        state: {
          outcome: null,
          requestedDateIst: null,
          requestedSlot: null,
          correctedAddressLine1: null,
          correctedLandmark: null,
          correctedCity: null,
          correctedPincode: null,
          paymentPreference: null,
          isConfirmedByCustomer: false,
          confirmedAt: null,
          resolvedAt: null,
        },
        recentMessages: [],
      };
      bundles.set(conversationId, bundle);
      return bundle;
    },
    loadConversationBundle: async (id: string) => bundles.get(id) ?? null,
    findMessageByProviderRef: async (ref: string) => providerRefs.get(ref) ?? null,
    appendMessage: async (input: AppendMessageInput) => {
      const bundle = bundles.get(input.conversationId);
      if (!bundle) throw new Error(`Conversation ${input.conversationId} not found.`);
      const seq = bundle.recentMessages.length + 1;
      bundle.recentMessages.push({
        senderType: input.senderType,
        content: input.content,
        language: input.language ?? LanguageCode.EN,
        createdAt: new Date(),
      });
      if (input.providerMessageRef) {
        providerRefs.set(input.providerMessageRef, { conversationId: input.conversationId });
      }
      return { id: `msg_${seq}`, sequenceNo: seq };
    },
    saveWorkflowUpdate: async (input: UpdateWorkflowPersistenceInput) => {
      const bundle = bundles.get(input.conversationId);
      if (!bundle) throw new Error(`Conversation ${input.conversationId} not found.`);
      bundle.conversationStatus = input.conversationStatus;
      bundle.workflowState = input.workflowState;
      if (input.detectedLanguage) bundle.detectedLanguage = input.detectedLanguage;
      Object.assign(bundle.state, input.statePatch);
      if (input.shipmentPatch?.status) bundle.shipmentStatus = input.shipmentPatch.status;
      if (input.shipmentPatch?.paymentMode) bundle.paymentMode = input.shipmentPatch.paymentMode;
      if (input.shipmentPatch?.addressLine1) bundle.addressLine1 = input.shipmentPatch.addressLine1;
      if (input.shipmentPatch?.pincode) bundle.pincode = input.shipmentPatch.pincode;
    },
  };

  const orchestrator = new AgentOrchestrator(new DemoDeterministicLlmProvider());
  const workflowEngine = new NdrRescueWorkflowEngine(
    repo,
    orchestrator,
    tmsClient,
    new TmsIdempotencyService(opStore),
    new TmsReconciliationService(tmsClient, opStore),
    { policyService: new PolicyService() }
  );

  return { fakeTms, workflowEngine, bundles };
}

describe("POST /api/eval/conversations & /api/eval/conversations/:id/messages", () => {
  it("creates an evaluation conversation, processes multi-turn confirmation, and executes TMS write-back", async () => {
    const { fakeTms, workflowEngine, bundles } = createInMemoryEvalWorkflowDeps();
    const app = createApp({
      evalConversation: {
        enabled: true,
        workflowEngine,
        resolveOrSyncNdrByAwb: async ({ awb, tmsApiKey, tenantKeyId }) => {
          if (tmsApiKey === "bad-key") {
            throw new TmsAuthenticationError("Unauthorized", 401);
          }
          if (awb !== "AWB_EVAL_1001") return null;
          return {
            brandId: "brand_eval_1",
            shipmentId: "ship_eval_1",
            ndrEventId: "ndr_eval_1",
            tenantKeyId,
            preferredLanguage: LanguageCode.EN,
          };
        },
      },
    });

    // Missing / invalid inputs
    const missingKeyRes = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "AWB_EVAL_1001" });
    expect(missingKeyRes.status).toBe(400);

    const missingAwbRes = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "   ", tms_api_key: "valid-key" });
    expect(missingAwbRes.status).toBe(400);

    const unknownAwbRes = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "AWB_DOES_NOT_EXIST", tms_api_key: "valid-key" });
    expect(unknownAwbRes.status).toBe(404);

    const unauthKeyRes = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "AWB_EVAL_1001", tms_api_key: "bad-key" });
    expect(unauthKeyRes.status).toBe(401);

    // Successful conversation creation
    const createRes = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "AWB_EVAL_1001", tms_api_key: "valid-key" });
    expect(createRes.status).toBe(201);
    expect(createRes.body.conversation_id).toBeTruthy();
    expect(Array.isArray(createRes.body.messages)).toBe(true);
    expect(createRes.body.messages[0].text).toContain("AWB_EVAL_1001");

    const conversationId = createRes.body.conversation_id as string;

    // Invalid conversation ID / message body
    const badConvRes = await request(app)
      .post("/api/eval/conversations/unknown_conv_999/messages")
      .send({ text: "Deliver tomorrow" });
    expect(badConvRes.status).toBe(404);

    const emptyTextRes = await request(app)
      .post(`/api/eval/conversations/${conversationId}/messages`)
      .send({ text: "" });
    expect(emptyTextRes.status).toBe(400);

    // Turn 1: Customer requests reattempt tomorrow morning -> agent asks confirmation (no TMS write yet)
    const turn1Res = await request(app)
      .post(`/api/eval/conversations/${conversationId}/messages`)
      .send({ text: "Please deliver tomorrow morning" });
    expect(turn1Res.status).toBe(200);
    expect(turn1Res.body.messages[0].text.length).toBeGreaterThan(0);
    expect(fakeTms.calls.filter((c) => c.method === "scheduleReattempt")).toHaveLength(0);
    expect(bundles.get(conversationId)?.workflowState).toBe("AWAITING_CONFIRMATION");

    // Turn 2: Concurrent confirmations -> serialized cleanly, only 1 TMS write dispatched
    const [turn2a, turn2b] = await Promise.all([
      request(app)
        .post(`/api/eval/conversations/${conversationId}/messages`)
        .send({ text: "Yes, confirm" }),
      request(app)
        .post(`/api/eval/conversations/${conversationId}/messages`)
        .send({ text: "Yes, confirm" }),
    ]);
    expect(turn2a.status).toBe(200);
    expect(turn2b.status).toBe(200);
    expect(fakeTms.calls.filter((c) => c.method === "scheduleReattempt")).toHaveLength(1);
    expect(bundles.get(conversationId)?.workflowState).toBe("COMPLETED");
    expect(bundles.get(conversationId)?.conversationStatus).toBe(ConversationStatus.RESOLVED);
  });

  it("returns 404 when EVAL_ENDPOINTS_ENABLED is false", async () => {
    const { workflowEngine } = createInMemoryEvalWorkflowDeps();
    const app = createApp({
      evalConversation: {
        enabled: false,
        workflowEngine,
        resolveOrSyncNdrByAwb: async () => null,
      },
    });

    const res = await request(app)
      .post("/api/eval/conversations")
      .send({ awb: "AWB_EVAL_1001", tms_api_key: "valid-key" });
    expect(res.status).toBe(404);
  });
});
