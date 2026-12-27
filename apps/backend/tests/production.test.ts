import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  ConversationChannel,
  ConversationStatus,
  HumanTakeoverStatus,
  LanguageCode,
  MessageSenderType,
  NdrReasonCode,
  OperationStatus,
  OptOutStatus,
  PaymentMode,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import { createApp } from "../src/app";
import {
  envSchema,
  getProductionEnvDiagnostic,
  resolveCorsAllowedOrigins,
  validateProductionEnv,
  type AppEnv,
} from "../src/config/env";
import {
  AgentOrchestrator,
  GeminiLlmProvider,
  type LlmProvider,
} from "../src/modules/agent";
import {
  buildReminderDedupeKey,
  ReminderService,
  type JobRecord,
  type JobRepository,
  type ReminderSendContext,
} from "../src/modules/jobs";
import {
  OptOutService,
  PolicyService,
  type OptOutIdentity,
  type OptOutRecord,
  type OptOutRepository,
} from "../src/modules/safety";
import {
  HumanTakeoverService,
  type HumanTakeoverRecord,
  type HumanTakeoverRepository,
  type RequestTakeoverInput,
} from "../src/modules/takeover";
import {
  TmsIdempotencyService,
  TmsReconciliationService,
  TmsTimeoutError,
  type CreateOperationInput,
  type TmsOperationRecord,
  type TmsOperationStore,
  type TmsTenantCredentials,
} from "../src/modules/tms";
import { EvalFakeTmsClient } from "../src/modules/eval/eval.tms";
import {
  NdrRescueWorkflowEngine,
  type AppendMessageInput,
  type UpdateWorkflowPersistenceInput,
  type WorkflowConversationBundle,
  type WorkflowRepository,
  type WorkflowStartInput,
} from "../src/modules/workflow";

// Synthetic test-only placeholder values (>= 32 chars, non-deployable, not real credentials).
const TEST_ONLY_PHONE_HASH_VALUE = "test-only-synthetic-phone-hash-placeholder-32ch";
const TEST_ONLY_INTERNAL_TOKEN_VALUE = "test-only-synthetic-internal-token-placeholder";
const TEST_ONLY_CHAT_TOKEN_VALUE = "test-only-synthetic-chat-token-placeholder-32ch";

function makeProdEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    NODE_ENV: "production",
    PORT: 5000,
    LOG_LEVEL: "info",
    FRONTEND_URL: "https://rescue.dellivery.example.com",
    CORS_ALLOWED_ORIGINS: undefined,
    DATABASE_URL: "postgresql://test_user:test_pass_only@db.internal:5432/dellivery_ndr_rescue",
    PHONE_HASH_SECRET: TEST_ONLY_PHONE_HASH_VALUE,
    GEMINI_API_KEY: "test-key-placeholder-not-real",
    GEMINI_MODEL: "gemini-3.5-flash-lite",
    GEMINI_TIMEOUT_MS: 15000,
    GEMINI_MAX_RETRIES: 2,
    AI_CONFIDENCE_THRESHOLD: 0.65,
    WORKER_ENABLED: true,
    WORKER_POLL_INTERVAL_MS: 5000,
    WORKER_CONCURRENCY: 2,
    JOB_LEASE_DURATION_MS: 30000,
    REMINDER_DELAY_MINUTES: 30,
    INTERNAL_API_TOKEN: TEST_ONLY_INTERNAL_TOKEN_VALUE,
    CHAT_TOKEN_SECRET: TEST_ONLY_CHAT_TOKEN_VALUE,
    CHAT_TOKEN_TTL_SECONDS: 86400,
    DEMO_MODE_ENABLED: false,
    OPS_AUTH_SECRET: undefined,
    OPS_SESSION_TTL_SECONDS: 28800,
    OPS_ACCESS_CODE: undefined,
    EVAL_DATASET_PATH: "../../data/raw/sample_conversations.jsonl",
    TMS_BASE_URL: "https://d2fx6o52qv8n2b.cloudfront.net",
    TMS_API_KEY: undefined,
    TMS_RATE_LIMIT_PER_MIN: 30,
    TMS_TIMEOUT_MS: 10000,
    TMS_MAX_RETRIES: 3,
    ...overrides,
  };
}

class InMemoryE2EStore
  implements
    WorkflowRepository,
    OptOutRepository,
    HumanTakeoverRepository,
    TmsOperationStore,
    JobRepository
{
  public bundle: WorkflowConversationBundle;
  public readonly messages: Array<{
    id: string;
    senderType: MessageSenderType;
    content: string;
    language: LanguageCode | null;
    providerMessageRef: string | null;
  }> = [];
  public readonly timelineEvents: string[] = [];
  public readonly operations = new Map<string, TmsOperationRecord>();
  private readonly optOuts = new Map<string, OptOutRecord>();
  private readonly takeovers: HumanTakeoverRecord[] = [];
  private readonly jobs = new Map<string, JobRecord>();
  private seq = 0;

  constructor(reasonCode: NdrReasonCode) {
    this.bundle = {
      brandId: "brand_e2e",
      tenantKeyId: "tenant_e2e",
      customerId: "cust_e2e",
      customerPhoneHash: "hmac_e2e_hash",
      hasReliablePhoneIdentity: true,
      shipmentId: "ship_e2e",
      awb: "AWB-E2E-001",
      shipmentStatus: ShipmentStatus.NDR_OPEN,
      paymentMode: PaymentMode.COD,
      shipmentCity: "Bengaluru",
      ndrEventId: "ndr_e2e",
      ndrReasonCode: reasonCode,
      courierRemark: "E2E test",
      conversationId: "conv_e2e",
      channel: ConversationChannel.WHATSAPP,
      conversationStatus: ConversationStatus.OPEN,
      workflowState: "NDR_RECEIVED",
      detectedLanguage: LanguageCode.EN,
      isAiPaused: false,
      brandConfig: {
        supportedLanguages: [LanguageCode.EN, LanguageCode.HI, LanguageCode.HINGLISH, LanguageCode.TA],
        allowedActions: [
          ShipmentOperationType.SCHEDULE_REATTEMPT,
          ShipmentOperationType.UPDATE_ADDRESS,
          ShipmentOperationType.SWITCH_PAYMENT_MODE,
          ShipmentOperationType.CONFIRM_RTO,
          ShipmentOperationType.OPT_OUT,
        ],
        maxReminders: 1,
      },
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
  }

  async lookupCustomerOptOutIdentity(brandId: string): Promise<OptOutIdentity | null> {
    return {
      brandId,
      customerId: this.bundle.customerId,
      phoneHash: this.bundle.customerPhoneHash,
      hasReliablePhoneIdentity: true,
    };
  }
  async createConversation(input: WorkflowStartInput): Promise<WorkflowConversationBundle> {
    if (input.preferredLanguage) this.bundle.detectedLanguage = input.preferredLanguage;
    return structuredClone(this.bundle);
  }
  async loadConversationBundle(): Promise<WorkflowConversationBundle | null> {
    this.bundle.recentMessages = this.messages.slice(-8).map((m) => ({
      senderType: m.senderType,
      content: m.content,
      language: m.language,
      createdAt: new Date(),
    }));
    return structuredClone(this.bundle);
  }
  async findMessageByProviderRef(ref: string) {
    const idx = this.messages.findIndex((m) => m.providerMessageRef === ref);
    if (idx < 0) return null;
    const next = this.messages.slice(idx + 1).find((m) => m.senderType !== MessageSenderType.CUSTOMER);
    return { conversationId: this.bundle.conversationId, replyAfterCustomer: next?.content ?? null };
  }
  async appendMessage(input: AppendMessageInput) {
    const sequenceNo = ++this.seq;
    const id = `msg_${sequenceNo}`;
    this.messages.push({
      id,
      senderType: input.senderType,
      content: input.content,
      language: input.language,
      providerMessageRef: input.providerMessageRef ?? null,
    });
    return { id, sequenceNo };
  }
  async saveWorkflowUpdate(input: UpdateWorkflowPersistenceInput) {
    this.bundle.conversationStatus = input.conversationStatus;
    this.bundle.workflowState = input.workflowState;
    if (input.detectedLanguage) this.bundle.detectedLanguage = input.detectedLanguage;
    if (input.statePatch.outcome !== undefined) this.bundle.state.outcome = input.statePatch.outcome;
    if (input.statePatch.requestedDateIst !== undefined)
      this.bundle.state.requestedDateIst = input.statePatch.requestedDateIst;
    if (input.statePatch.requestedSlot !== undefined)
      this.bundle.state.requestedSlot = input.statePatch.requestedSlot;
    if (input.statePatch.correctedAddressLine1 !== undefined)
      this.bundle.state.correctedAddressLine1 = input.statePatch.correctedAddressLine1;
    if (input.statePatch.correctedLandmark !== undefined)
      this.bundle.state.correctedLandmark = input.statePatch.correctedLandmark;
    if (input.statePatch.correctedCity !== undefined)
      this.bundle.state.correctedCity = input.statePatch.correctedCity;
    if (input.statePatch.correctedPincode !== undefined)
      this.bundle.state.correctedPincode = input.statePatch.correctedPincode;
    if (input.statePatch.paymentPreference !== undefined)
      this.bundle.state.paymentPreference = input.statePatch.paymentPreference;
    if (input.statePatch.isConfirmedByCustomer !== undefined)
      this.bundle.state.isConfirmedByCustomer = input.statePatch.isConfirmedByCustomer;
    if (input.shipmentPatch?.status) this.bundle.shipmentStatus = input.shipmentPatch.status;
    if (input.shipmentPatch?.paymentMode) this.bundle.paymentMode = input.shipmentPatch.paymentMode;
    if (input.timelineEvents) {
      for (const ev of input.timelineEvents) this.timelineEvents.push(ev.eventType);
    }
  }

  async findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const r = this.optOuts.get(`${brandId}:${phoneHash}`);
    return r && r.status === OptOutStatus.ACTIVE ? r : null;
  }
  async upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord> {
    const rec: OptOutRecord = {
      id: `opt_${this.optOuts.size + 1}`,
      brandId: params.brandId,
      customerId: params.customerId,
      phoneHash: params.phoneHash,
      status: OptOutStatus.ACTIVE,
      source: params.source,
      optedOutAt: new Date(),
      cancelledAt: null,
    };
    this.optOuts.set(`${params.brandId}:${params.phoneHash}`, rec);
    return rec;
  }
  async cancelOptOut() {
    return null;
  }

  async findActiveByConversation(brandId: string, conversationId: string) {
    return (
      this.takeovers.find(
        (t) =>
          t.brandId === brandId &&
          t.conversationId === conversationId &&
          t.status !== HumanTakeoverStatus.RESOLVED &&
          t.status !== HumanTakeoverStatus.CLOSED
      ) ?? null
    );
  }
  async findById(brandId: string, takeoverId: string) {
    return this.takeovers.find((t) => t.brandId === brandId && t.id === takeoverId) ?? null;
  }
  async listByConversation(brandId: string, conversationId: string) {
    return this.takeovers.filter((t) => t.brandId === brandId && t.conversationId === conversationId);
  }
  async createTakeoverAndPauseAi(input: RequestTakeoverInput): Promise<HumanTakeoverRecord> {
    const rec: HumanTakeoverRecord = {
      id: `tk_${this.takeovers.length + 1}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      operatorRef: input.operatorRef ?? null,
      reason: input.reason,
      status: HumanTakeoverStatus.REQUESTED,
      resolutionNotes: null,
      startedAt: new Date(),
      endedAt: null,
    };
    this.takeovers.push(rec);
    this.bundle.isAiPaused = true;
    this.bundle.conversationStatus = ConversationStatus.HANDED_OVER;
    return rec;
  }
  async updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord> {
    const t = this.takeovers.find((x) => x.brandId === params.brandId && x.id === params.takeoverId)!;
    t.status = params.status;
    if (params.operatorRef !== undefined) t.operatorRef = params.operatorRef;
    if (params.resolutionNotes !== undefined) t.resolutionNotes = params.resolutionNotes;
    if (params.endedAt !== undefined) t.endedAt = params.endedAt;
    return t;
  }
  async resumeConversationAutomation(params: {
    brandId: string;
    conversationId: string;
    actorId: string;
  }) {
    if (this.bundle.brandId === params.brandId && this.bundle.conversationId === params.conversationId) {
      this.bundle.isAiPaused = false;
      this.bundle.conversationStatus = ConversationStatus.AWAITING_CUSTOMER;
    }
    return { conversationStatus: this.bundle.conversationStatus, isAiPaused: this.bundle.isAiPaused };
  }
  async getConversationSafetyState(brandId: string, conversationId: string) {
    if (this.bundle.brandId !== brandId || this.bundle.conversationId !== conversationId) return null;
    return {
      id: this.bundle.conversationId,
      shipmentId: this.bundle.shipmentId,
      ndrEventId: this.bundle.ndrEventId,
      status: this.bundle.conversationStatus,
      isAiPaused: this.bundle.isAiPaused,
    };
  }

  async findByIdempotencyKey(key: string) {
    return this.operations.get(key) ?? null;
  }
  async getOrCreatePending(input: CreateOperationInput) {
    const existing = this.operations.get(input.idempotencyKey);
    if (existing) return { record: existing, created: false };
    const rec: TmsOperationRecord = {
      id: `op_${this.operations.size + 1}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      ndrEventId: input.ndrEventId ?? null,
      operationType: input.operationType,
      idempotencyKey: input.idempotencyKey,
      status: OperationStatus.PENDING,
      attemptCount: 0,
      requestMetadata: input.requestMetadata ?? null,
      responseMetadata: null,
      correlationId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.operations.set(input.idempotencyKey, rec);
    return { record: rec, created: true };
  }
  async claimForExecution(id: string) {
    const rec = [...this.operations.values()].find((r) => r.id === id);
    if (!rec || (rec.status !== OperationStatus.PENDING && rec.status !== OperationStatus.FAILED)) {
      return null;
    }
    rec.status = OperationStatus.IN_PROGRESS;
    rec.attemptCount += 1;
    return rec;
  }
  async markSucceeded(id: string, meta: unknown) {
    const rec = [...this.operations.values()].find((r) => r.id === id)!;
    rec.status = OperationStatus.SUCCEEDED;
    rec.responseMetadata = meta as Record<string, unknown>;
    return rec;
  }
  async markFailed(id: string, code: string, msg: string) {
    const rec = [...this.operations.values()].find((r) => r.id === id)!;
    rec.status = OperationStatus.FAILED;
    rec.lastErrorCode = code;
    rec.lastErrorMessage = msg;
    return rec;
  }
  async markUnknown(id: string, code: string, msg: string) {
    const rec = [...this.operations.values()].find((r) => r.id === id)!;
    rec.status = OperationStatus.UNKNOWN;
    rec.lastErrorCode = code;
    rec.lastErrorMessage = msg;
    return rec;
  }

  async scheduleJob(input: {
    brandId: string;
    shipmentId?: string | null;
    ndrEventId?: string | null;
    conversationId?: string | null;
    jobType: JobRecord["jobType"];
    dedupeKey: string;
    scheduledAt: Date;
    maxAttempts?: number;
  }) {
    const existing = this.jobs.get(input.dedupeKey);
    if (existing) return { job: existing, created: false };
    const job: JobRecord = {
      id: `job_${this.jobs.size + 1}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId ?? null,
      ndrEventId: input.ndrEventId ?? null,
      conversationId: input.conversationId ?? null,
      jobType: input.jobType,
      dedupeKey: input.dedupeKey,
      status: "SCHEDULED",
      scheduledAt: input.scheduledAt,
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? 3,
      nextRetryAt: null,
      claimToken: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      providerMessageRef: null,
      completedAt: null,
      cancelledAt: null,
      cancellationReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.jobs.set(input.dedupeKey, job);
    return { job, created: true };
  }
  async claimNextDueJob() {
    return null;
  }
  async completeJob() {
    return true;
  }
  async scheduleRetry() {
    return true;
  }
  async failJob() {
    return true;
  }
  async cancelJob(jobId: string, reason: string) {
    for (const j of this.jobs.values()) {
      if (j.id === jobId) {
        j.status = "CANCELLED";
        j.cancellationReason = reason;
        return true;
      }
    }
    return false;
  }
  async cancelPendingRemindersForConversation(conversationId: string, reason: string) {
    let count = 0;
    for (const j of this.jobs.values()) {
      if (j.conversationId === conversationId && j.status === "SCHEDULED") {
        j.status = "CANCELLED";
        j.cancellationReason = reason;
        count += 1;
      }
    }
    return count;
  }
  async loadReminderContext(): Promise<ReminderSendContext | null> {
    return {
      jobId: "job_1",
      brandId: this.bundle.brandId,
      shipmentId: this.bundle.shipmentId,
      ndrEventId: this.bundle.ndrEventId,
      conversationId: this.bundle.conversationId,
      customerId: this.bundle.customerId,
      customerPhoneHash: this.bundle.customerPhoneHash,
      hasReliablePhoneIdentity: this.bundle.hasReliablePhoneIdentity,
      isCustomerOptedOut: (await this.findActiveOptOut(this.bundle.brandId, this.bundle.customerPhoneHash)) !== null,
      awb: this.bundle.awb,
      ndrReasonCode: this.bundle.ndrReasonCode,
      ndrProcessingStatus: "PENDING",
      shipmentStatus: this.bundle.shipmentStatus,
      conversationStatus: this.bundle.conversationStatus,
      detectedLanguage: this.bundle.detectedLanguage ?? LanguageCode.EN,
      isAiPaused: this.bundle.isAiPaused,
      customerReplyCount: this.messages.filter((m) => m.senderType === MessageSenderType.CUSTOMER).length,
      reminderCount: 0,
      brandConfig: {
        supportedLanguages: [LanguageCode.EN, LanguageCode.HI, LanguageCode.HINGLISH, LanguageCode.TA],
        allowedActions: [ShipmentOperationType.SCHEDULE_REATTEMPT, ShipmentOperationType.OPT_OUT],
        maxReminders: 1,
      },
    };
  }
  async recordSentReminder() {}
}

describe("Phase 13 — Production Hardening, Readiness & E2E Verification", () => {
  it("validates production environment configuration and rejects unsafe secrets, demo mode, and wildcard CORS", () => {
    expect(() => validateProductionEnv(makeProdEnv())).not.toThrow();

    expect(() =>
      validateProductionEnv(makeProdEnv({ PHONE_HASH_SECRET: "replace-with-secret-0000000000000000" }))
    ).toThrow(/PHONE_HASH_SECRET/i);

    expect(() =>
      validateProductionEnv(makeProdEnv({ DEMO_MODE_ENABLED: true }))
    ).toThrow(/DEMO_MODE_ENABLED/i);

    expect(() =>
      validateProductionEnv(makeProdEnv({ CORS_ALLOWED_ORIGINS: "*" }))
    ).toThrow(/Wildcard CORS/i);

    expect(
      resolveCorsAllowedOrigins({
        NODE_ENV: "production",
        FRONTEND_URL: "https://a.example.com",
        CORS_ALLOWED_ORIGINS: "https://a.example.com, https://ops.example.com",
      })
    ).toEqual(["https://a.example.com", "https://ops.example.com"]);
  });

  it("exposes /api/ready distinguishing dependency readiness and sets security headers without leaking internals", async () => {
    const healthyApp = createApp({ readinessCheck: async () => true });
    const okRes = await request(healthyApp).get("/api/ready");
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.status).toBe("ready");
    expect(okRes.body.data.database).toBe("connected");
    expect(okRes.headers["referrer-policy"]).toBe("no-referrer");
    expect(okRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(okRes.headers["x-frame-options"]).toBe("DENY");

    const failingApp = createApp({
      readinessCheck: async () => {
        throw new Error("FATAL: password authentication failed for postgresql://user:secret@host/db");
      },
    });
    const failRes = await request(failingApp).get("/api/ready");
    expect(failRes.status).toBe(503);
    expect(JSON.stringify(failRes.body)).not.toContain("postgresql://");
    expect(JSON.stringify(failRes.body)).not.toContain("secret");
  });

  it("Scenario E & F: STOP opt-out cancels pending reminders and HumanTakeover keeps AI paused until explicit resume", async () => {
    const store = new InMemoryE2EStore(NdrReasonCode.CUSTOMER_NOT_REACHABLE);
    const optOutService = new OptOutService(store);
    const takeoverService = new HumanTakeoverService(store);
    const reminderService = new ReminderService(
      store,
      { sendReminder: async () => ({ providerMessageRef: "ref_1" }) },
      optOutService
    );
    const tmsClient = new EvalFakeTmsClient().asTmsClient();
    const creds: TmsTenantCredentials = { tenantKeyId: "tenant_e2e", apiKey: "test-tms-key" };
    const scriptedProvider: LlmProvider = {
      providerName: "test",
      modelName: "test",
      generateStructuredJson: async () => ({
        provider: "test",
        modelName: "test",
        latencyMs: 1,
        rawText: JSON.stringify({
          detectedLanguage: "EN",
          intent: "GREETING",
          confidence: 0.9,
          extractedEntities: {},
          clarificationRequired: false,
          clarificationReason: null,
          suggestedResponse: "How can I help?",
          suggestedNextStep: "COLLECT_INFO",
          safetyFlags: {
            promptInjectionDetected: false,
            refundOrDiscountRequested: false,
            abuseDetected: false,
            optOutDetected: false,
            unsupportedPromiseAttempted: false,
          },
          reasoning: "Greeting",
        }),
      }),
    };

    const engine = new NdrRescueWorkflowEngine(
      store,
      new AgentOrchestrator(scriptedProvider),
      tmsClient,
      new TmsIdempotencyService(store),
      new TmsReconciliationService(tmsClient, store),
      { policyService: new PolicyService(), optOutService, takeoverService }
    );

    await engine.startConversation({
      brandId: store.bundle.brandId,
      shipmentId: store.bundle.shipmentId,
      ndrEventId: store.bundle.ndrEventId,
      channel: ConversationChannel.WHATSAPP,
    });

    // Schedule reminder, then assign human takeover
    const scheduled = await reminderService.scheduleReminderForConversation({
      conversationId: store.bundle.conversationId,
      delayMinutes: 30,
    });
    expect(scheduled.scheduled).toBe(true);
    expect(buildReminderDedupeKey(store.bundle.conversationId)).toBe("reminder:conv_e2e");

    const { takeover: tk } = await takeoverService.requestTakeover({
      brandId: store.bundle.brandId,
      shipmentId: store.bundle.shipmentId,
      conversationId: store.bundle.conversationId,
      reason: "Customer requested human support",
    });
    await takeoverService.assignTakeover({
      brandId: store.bundle.brandId,
      takeoverId: tk.id,
      operatorRef: "ops-lead",
    });
    await takeoverService.resolveTakeover({
      brandId: store.bundle.brandId,
      takeoverId: tk.id,
      resolutionNotes: "Checked",
    });
    // Resolving takeover does NOT resume AI automatically
    expect(store.bundle.isAiPaused).toBe(true);

    // Explicit resume restores AI
    await takeoverService.resumeAutomation({
      brandId: store.bundle.brandId,
      conversationId: store.bundle.conversationId,
      actorId: "ops-lead",
    });
    expect(store.bundle.isAiPaused).toBe(false);

    // STOP opt-out suppresses further reminders & outreach
    const stopTurn = await engine.handleCustomerMessage({
      conversationId: store.bundle.conversationId,
      customerMessage: "STOP",
      providerMessageRef: "e2e_stop_1",
      credentials: creds,
    });
    expect(stopTurn.workflowState).toBe("OPTED_OUT");

    await store.cancelPendingRemindersForConversation(store.bundle.conversationId, "CUSTOMER_OPTED_OUT");
    const postStopCtx = await store.loadReminderContext();
    const eligibility = await reminderService.evaluateEligibility(postStopCtx!);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reason).toBe("CUSTOMER_OPTED_OUT");
  });

  it("Scenario G & H: preserves UNKNOWN on ambiguous TMS timeout and falls back safely on Gemini failure without TMS mutation", async () => {
    const store = new InMemoryE2EStore(NdrReasonCode.CUSTOMER_NOT_REACHABLE);
    const fakeTms = new EvalFakeTmsClient();
    const tmsClient = fakeTms.asTmsClient();
    const idem = new TmsIdempotencyService(store);
    const recon = new TmsReconciliationService(tmsClient, store);
    const creds: TmsTenantCredentials = { tenantKeyId: "tenant_e2e", apiKey: "test-tms-key" };

    // Scenario G: ambiguous timeout -> UNKNOWN preserved
    const timeoutRes = await idem.execute(
      {
        brandId: store.bundle.brandId,
        shipmentId: store.bundle.shipmentId,
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: "e2e_amb_1",
      },
      async () => {
        throw new TmsTimeoutError("Timeout", { outcomeUnknown: true });
      }
    );
    expect(timeoutRes.operation.status).toBe(OperationStatus.UNKNOWN);
    const reconciled = await recon.reconcileUnknownOperation(creds, store.bundle.awb, "e2e_amb_1");
    expect(reconciled.operation.status).toBe(OperationStatus.UNKNOWN);

    // Scenario H: Gemini provider HTTP 500 -> safe fallback, 0 TMS writes
    const failingGemini = new GeminiLlmProvider(
      { apiKey: "secret_e2e_key", modelName: "gemini-3.5-flash-lite", maxAttempts: 1 },
      { fetchImpl: async () => new Response("Internal error", { status: 500 }), sleep: async () => {} }
    );
    const engine = new NdrRescueWorkflowEngine(
      store,
      new AgentOrchestrator(failingGemini),
      tmsClient,
      idem,
      recon,
      { policyService: new PolicyService(), optOutService: new OptOutService(store), takeoverService: new HumanTakeoverService(store) }
    );

    const turn = await engine.handleCustomerMessage({
      conversationId: store.bundle.conversationId,
      customerMessage: "Tomorrow morning please",
      providerMessageRef: "e2e_gem_fail",
      credentials: creds,
    });
    expect(turn.operationType).toBeUndefined();
    expect(fakeTms.calls.filter((c) => c.method === "scheduleReattempt")).toHaveLength(0);
    expect(turn.responseText).not.toContain("secret_e2e_key");
  });
});

describe("Environment boolean parsing and production diagnostic", () => {
  it("parses exact true/false strings with whitespace trimming and rejects invalid boolean strings", () => {
    // Synthetic test-only fixtures (>= 32 chars, clearly non-deployable).
    const baseProdRaw = {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://test_user:test_pass_only@db.internal:5432/dellivery_ndr_rescue",
      PHONE_HASH_SECRET: TEST_ONLY_PHONE_HASH_VALUE,
      CHAT_TOKEN_SECRET: TEST_ONLY_CHAT_TOKEN_VALUE,
      INTERNAL_API_TOKEN: TEST_ONLY_INTERNAL_TOKEN_VALUE,
      FRONTEND_URL: "https://reroutepilot.vercel.app",
    };

    const falseRes = envSchema.safeParse({
      ...baseProdRaw,
      DEMO_MODE_ENABLED: "false",
      WORKER_ENABLED: " false ",
      EVAL_ENDPOINTS_ENABLED: "TRUE",
      OUTCOME_SYNC_ENABLED: "FALSE",
    });
    expect(falseRes.success).toBe(true);
    if (falseRes.success) {
      expect(falseRes.data.DEMO_MODE_ENABLED).toBe(false);
      expect(falseRes.data.WORKER_ENABLED).toBe(false);
      expect(falseRes.data.EVAL_ENDPOINTS_ENABLED).toBe(true);
      expect(falseRes.data.OUTCOME_SYNC_ENABLED).toBe(false);
      expect(() => validateProductionEnv(falseRes.data)).not.toThrow();

      const diag = getProductionEnvDiagnostic(falseRes.data);
      expect(diag).toEqual({
        nodeEnvIsProduction: true,
        databaseUrlValid: true,
        phoneHashSecretValid: true,
        chatTokenSecretValid: true,
        internalApiTokenValid: true,
        demoModeDisabled: true,
        corsOriginsValid: true,
      });
    }

    const trueRes = envSchema.safeParse({
      ...baseProdRaw,
      DEMO_MODE_ENABLED: " true ",
    });
    expect(trueRes.success).toBe(true);
    if (trueRes.success) {
      expect(trueRes.data.DEMO_MODE_ENABLED).toBe(true);
      expect(() => validateProductionEnv(trueRes.data)).toThrow(
        /DEMO_MODE_ENABLED must be false in production/
      );
    }

    const missingRes = envSchema.safeParse({
      ...baseProdRaw,
    });
    expect(missingRes.success).toBe(true);
    if (missingRes.success) {
      expect(missingRes.data.DEMO_MODE_ENABLED).toBe(true);
      expect(missingRes.data.WORKER_ENABLED).toBe(false);
    }

    for (const bad of ["yes", "no", "1", "0", "invalid"]) {
      const badRes = envSchema.safeParse({
        ...baseProdRaw,
        DEMO_MODE_ENABLED: bad,
      });
      expect(badRes.success).toBe(false);
    }
  });
});
