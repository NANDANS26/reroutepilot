import { randomUUID } from "node:crypto";
import {
  ConversationStatus,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  OptOutStatus,
  ShipmentOperationType,
} from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  AgentOrchestrator,
  buildEmptyEntities,
  type LlmProvider,
} from "../src/modules/agent";
import {
  detectDeterministicOptOutCommand,
  OptOutService,
  PolicyService,
  redactSensitiveText,
  sanitizeMetadata,
  toPolicyStage,
  type OptOutRecord,
  type OptOutRepository,
} from "../src/modules/safety";
import {
  evaluateReconciliationEvidence,
  TmsClient,
  TmsIdempotencyService,
  TmsReconciliationService,
  type CreateOperationInput,
  type TmsOperationRecord,
  type TmsOperationStore,
  type TmsTenantCredentials,
} from "../src/modules/tms";
import {
  NdrRescueWorkflowEngine,
  type AppendMessageInput,
  type UpdateWorkflowPersistenceInput,
  type WorkflowConversationBundle,
  type WorkflowRepository,
  type WorkflowStartInput,
} from "../src/modules/workflow";

const CREDS: TmsTenantCredentials = { tenantKeyId: "tenant-1", apiKey: "sk_test_secret_999" };

class InMemoryOptOutRepo implements OptOutRepository {
  public readonly records = new Map<string, OptOutRecord>();
  public remindersCancelled = 0;
  public conversationsSuppressed = 0;
  public failOnUpsert = false;

  async findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const rec = this.records.get(`${brandId}:${phoneHash}`);
    return rec && rec.status === OptOutStatus.ACTIVE ? rec : null;
  }

  async upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord> {
    if (this.failOnUpsert) {
      throw new Error("Simulated DB opt-out write failure");
    }
    const key = `${params.brandId}:${params.phoneHash}`;
    const existing = this.records.get(key);
    if (existing) {
      existing.status = OptOutStatus.ACTIVE;
      existing.revokedAt = null;
      existing.source = params.source;
      return { ...existing };
    }
    const created: OptOutRecord = {
      id: randomUUID(),
      brandId: params.brandId,
      customerId: params.customerId,
      phoneHash: params.phoneHash,
      status: OptOutStatus.ACTIVE,
      source: params.source,
      optedOutAt: new Date(),
      revokedAt: null,
    };
    this.records.set(key, created);
    return { ...created };
  }

  async revokeOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const key = `${brandId}:${phoneHash}`;
    const existing = this.records.get(key);
    if (!existing) return null;
    existing.status = OptOutStatus.REVOKED;
    existing.revokedAt = new Date();
    return { ...existing };
  }

  async suppressCustomerConversationsAndReminders() {
    this.remindersCancelled += 1;
    this.conversationsSuppressed += 1;
    return { cancelledReminders: 1, suppressedConversations: 1 };
  }
}

describe("Deterministic STOP & Opt-Out Enforcement", () => {
  it.each([
    "STOP",
    "stop",
    "Stop!!",
    "unsubscribe",
    "OPT OUT",
    "stop messaging me",
    "Don't contact me",
    "mat bhejo",
    "message band karo",
    "स्टॉप",
    "நிறுத்து",
  ])("recognizes opt-out command: %s", (msg) => {
    expect(detectDeterministicOptOutCommand(msg)).toBe(true);
  });

  it.each([
    "Deliver near bus stop tomorrow",
    "Please don't stop my delivery",
    "I am frustrated with the courier delay",
    "Kal evening bhej do",
  ])("does NOT falsely trigger opt-out on ordinary message: %s", (msg) => {
    expect(detectDeterministicOptOutCommand(msg)).toBe(false);
  });

  it("enforces brand-scoped opt-out, suppresses reminders & new outreach, is idempotent, and never auto-resubscribes", async () => {
    const optOutRepo = new InMemoryOptOutRepo();
    const optOutService = new OptOutService(optOutRepo);

    const custA = {
      brandId: "brand-A",
      customerId: "cust-A",
      phoneHash: "same-phone-hash",
      hasReliablePhoneIdentity: true,
    };
    const custB = {
      brandId: "brand-B",
      customerId: "cust-B",
      phoneHash: "same-phone-hash",
      hasReliablePhoneIdentity: true,
    };

    await optOutService.enforceOptOut({ identity: custA, source: "CUSTOMER_STOP" });
    // Repeated STOP is idempotent
    await optOutService.enforceOptOut({ identity: custA, source: "CUSTOMER_STOP" });

    expect(await optOutService.isSuppressed(custA)).toBe(true);
    // Tenant/Brand isolation: Brand B is NOT suppressed by Brand A opt-out
    expect(await optOutService.isSuppressed(custB)).toBe(false);
    expect(optOutRepo.remindersCancelled).toBe(2);

    // Explicit re-subscription requires verified phone identity
    await expect(
      optOutService.explicitResubscribe({
        brandId: "brand-A",
        phoneHash: "sentinel",
        hasReliablePhoneIdentity: false,
      })
    ).rejects.toThrow();

    await optOutService.explicitResubscribe(custA);
    expect(await optOutService.isSuppressed(custA)).toBe(false);
  });

  it("fails safely when phone identity is missing", async () => {
    const optOutService = new OptOutService(new InMemoryOptOutRepo());
    expect(
      await optOutService.isSuppressed({
        brandId: "brand-A",
        phoneHash: "",
        hasReliablePhoneIdentity: false,
      })
    ).toBe(true);
  });
});

describe("PII Redaction & Metadata Sanitization", () => {
  it("redacts phones, emails, bearer tokens, and API keys from text and metadata", () => {
    const raw =
      "Call +91 9876543210, mail a@b.com, Bearer tok_12345, AIzaSyDummyKey1234567890, sk_test_abc123456789";
    const redacted = redactSensitiveText(raw);

    expect(redacted).not.toContain("9876543210");
    expect(redacted).not.toContain("a@b.com");
    expect(redacted).not.toContain("tok_12345");
    expect(redacted).not.toContain("AIzaSyDummyKey1234567890");
    expect(redacted).not.toContain("sk_test_abc123456789");

    const cleanMeta = sanitizeMetadata({
      awb: "AWB-1",
      phone: "9876543210",
      address_line1: "Secret House",
      nested: { apiKey: "secret", note: "Reach 9876543210" },
    });

    expect(cleanMeta?.awb).toBe("AWB-1");
    expect(cleanMeta?.phone).toBe("[REDACTED]");
    expect(cleanMeta?.address_line1).toBe("[REDACTED]");
    expect((cleanMeta?.nested as Record<string, unknown>).apiKey).toBe("[REDACTED]");
    expect((cleanMeta?.nested as Record<string, unknown>).note).not.toContain("9876543210");
  });
});

describe("Centralized Policy Enforcement & Operation State Mapping", () => {
  const policy = new PolicyService();

  it("blocks refunds, discounts, and premature delivery promises across all 4 languages", () => {
    for (const lang of [LanguageCode.EN, LanguageCode.HI, LanguageCode.HINGLISH, LanguageCode.TA]) {
      const refusal = policy.getRefundDiscountRefusal(lang);
      expect(refusal.length).toBeGreaterThan(10);

      const blocked = policy.enforceSafeCustomerResponse({
        candidateText: "Sure, 20% discount approved!",
        language: lang,
        refundOrDiscountRequested: true,
      });
      expect(blocked.policyBlocked).toBe(true);
      expect(blocked.text).toBe(refusal);
    }

    const guarantee = policy.enforceSafeCustomerResponse({
      candidateText: "Your delivery has been rescheduled successfully for tomorrow.",
      language: LanguageCode.EN,
    });
    expect(guarantee.policyBlocked).toBe(true);
    expect(guarantee.text).not.toMatch(/has been rescheduled successfully/i);
  });

  it("maps every operation status deterministically without false success claims", () => {
    expect(toPolicyStage(undefined)).toBe("NOT_DISPATCHED");
    expect(toPolicyStage(OperationStatus.PENDING)).toBe("PENDING");
    expect(toPolicyStage(OperationStatus.IN_PROGRESS)).toBe("IN_PROGRESS");
    expect(toPolicyStage(OperationStatus.UNKNOWN)).toBe("UNKNOWN");
    expect(toPolicyStage(OperationStatus.FAILED)).toBe("FAILED");
    expect(toPolicyStage(OperationStatus.SUCCEEDED)).toBe("SUCCEEDED");

    for (const stage of ["NOT_DISPATCHED", "PENDING", "IN_PROGRESS", "UNKNOWN", "FAILED"] as const) {
      const msg = policy.mapOperationStateToResponse(LanguageCode.EN, stage, "REATTEMPT");
      expect(msg).not.toMatch(/^Confirmed!/i);
    }
    expect(policy.mapOperationStateToResponse(LanguageCode.EN, "SUCCEEDED", "REATTEMPT")).toMatch(
      /^Confirmed!/
    );
  });
});

describe("Phase 06 Payment-Mode Reconciliation & Workflow Opt-Out Integration", () => {
  it("does NOT falsely confirm prepaid when previousPaymentMode was already PREPAID", () => {
    const op: TmsOperationRecord = {
      id: "op-1",
      brandId: "b1",
      shipmentId: "s1",
      operationType: ShipmentOperationType.SWITCH_PAYMENT_MODE,
      status: OperationStatus.UNKNOWN,
      idempotencyKey: "k1",
      attemptCount: 1,
      requestMetadata: { mode: "prepaid", previousPaymentMode: "PREPAID" },
    };
    const ev = evaluateReconciliationEvidence(op, {
      awb: "AWB-1",
      payment_mode: "prepaid",
      timeline: [],
    });
    expect(ev.outcome).toBe("INCONCLUSIVE");
    expect(ev.reconciled).toBe(false);
  });

  it("confirms prepaid when previousPaymentMode was COD and shipment transitioned to prepaid", () => {
    const op: TmsOperationRecord = {
      id: "op-2",
      brandId: "b1",
      shipmentId: "s1",
      operationType: ShipmentOperationType.SWITCH_PAYMENT_MODE,
      status: OperationStatus.UNKNOWN,
      idempotencyKey: "k2",
      attemptCount: 1,
      requestMetadata: { mode: "prepaid", previousPaymentMode: "COD" },
    };
    const ev = evaluateReconciliationEvidence(op, {
      awb: "AWB-1",
      payment_mode: "prepaid",
      timeline: [],
    });
    expect(ev.outcome).toBe("SUCCEEDED");
    expect(ev.reconciled).toBe(true);
  });

  it("blocks new conversations and normal turns after STOP, and fails safely if opt-out persistence throws", async () => {
    const optOutRepo = new InMemoryOptOutRepo();
    const optOutService = new OptOutService(optOutRepo);

    const bundles = new Map<string, WorkflowConversationBundle>();
    const repo: WorkflowRepository = {
      lookupCustomerOptOutIdentity: async (brandId) => ({
        brandId,
        customerId: "cust-1",
        phoneHash: "hash-1",
        hasReliablePhoneIdentity: true,
      }),
      createConversation: async (input: WorkflowStartInput) => {
        const id = randomUUID();
        const b: WorkflowConversationBundle = {
          brandId: input.brandId,
          tenantKeyId: "tenant-1",
          customerId: "cust-1",
          customerPhoneHash: "hash-1",
          hasReliablePhoneIdentity: true,
          shipmentId: input.shipmentId,
          awb: "AWB-1",
          shipmentStatus: "NDR_OPEN",
          paymentMode: "COD",
          shipmentCity: "Bengaluru",
          ndrEventId: input.ndrEventId,
          ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
          courierRemark: null,
          conversationId: id,
          channel: "WEB_CHAT",
          conversationStatus: ConversationStatus.OPEN,
          workflowState: "NDR_RECEIVED",
          detectedLanguage: LanguageCode.EN,
          isAiPaused: false,
          brandConfig: null,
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
        bundles.set(id, b);
        return structuredClone(b);
      },
      loadConversationBundle: async (id) => {
        const b = bundles.get(id);
        return b ? structuredClone(b) : null;
      },
      findMessageByProviderRef: async () => null,
      appendMessage: async (_input: AppendMessageInput) => ({ id: randomUUID(), sequenceNo: 1 }),
      saveWorkflowUpdate: async (input: UpdateWorkflowPersistenceInput) => {
        const b = bundles.get(input.conversationId)!;
        b.workflowState = input.workflowState;
        b.conversationStatus = input.conversationStatus;
      },
    };

    const llmProvider: LlmProvider = {
      providerName: "gemini",
      modelName: "gemini-2.5-flash",
      generateStructuredJson: vi.fn(async () => ({
        provider: "gemini",
        modelName: "gemini-2.5-flash",
        rawText: JSON.stringify({
          detectedLanguage: "EN",
          intent: "REATTEMPT_REQUEST",
          confidence: 0.95,
          extractedEntities: buildEmptyEntities(),
          clarificationRequired: false,
          clarificationReason: null,
          suggestedResponse: "Ok",
          suggestedNextStep: "COLLECT_INFO",
          safetyFlags: {
            promptInjectionDetected: false,
            refundOrDiscountRequested: false,
            abuseDetected: false,
            optOutDetected: false,
            unsupportedPromiseAttempted: false,
          },
          reasoning: "test",
        }),
        latencyMs: 10,
      })),
    };

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const tmsClient = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 1 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );
    const opStore: TmsOperationStore = {
      findByIdempotencyKey: async () => null,
      getOrCreatePending: async (input: CreateOperationInput) => ({
        record: {
          id: "op-opt",
          brandId: input.brandId,
          shipmentId: input.shipmentId,
          operationType: input.operationType,
          status: OperationStatus.PENDING,
          idempotencyKey: input.idempotencyKey,
          attemptCount: 0,
        },
        created: true,
      }),
      claimForExecution: async (id) => ({
        id,
        brandId: "brand-1",
        shipmentId: "ship-1",
        operationType: ShipmentOperationType.OPT_OUT,
        status: OperationStatus.IN_PROGRESS,
        idempotencyKey: "k",
        attemptCount: 1,
      }),
      markSucceeded: async (id) => ({
        id,
        brandId: "brand-1",
        shipmentId: "ship-1",
        operationType: ShipmentOperationType.OPT_OUT,
        status: OperationStatus.SUCCEEDED,
        idempotencyKey: "k",
        attemptCount: 1,
      }),
      markFailed: async (id) => ({
        id,
        brandId: "brand-1",
        shipmentId: "ship-1",
        operationType: ShipmentOperationType.OPT_OUT,
        status: OperationStatus.FAILED,
        idempotencyKey: "k",
        attemptCount: 1,
      }),
      markUnknown: async (id) => ({
        id,
        brandId: "brand-1",
        shipmentId: "ship-1",
        operationType: ShipmentOperationType.OPT_OUT,
        status: OperationStatus.UNKNOWN,
        idempotencyKey: "k",
        attemptCount: 1,
      }),
    };

    const engine = new NdrRescueWorkflowEngine(
      repo,
      new AgentOrchestrator(llmProvider),
      tmsClient,
      new TmsIdempotencyService(opStore),
      new TmsReconciliationService(tmsClient, opStore),
      { optOutService }
    );

    const started = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });

    // Customer sends STOP -> LLM is NOT called, opt-out is persisted + TMS opt-out dispatched
    const stopRes = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "STOP",
      credentials: CREDS,
    });
    expect(stopRes.workflowState).toBe("OPTED_OUT");
    expect(stopRes.suppressed).toBe(true);
    expect(llmProvider.generateStructuredJson).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Ordinary follow-up message from opted-out customer stays suppressed
    const followUp = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Deliver tomorrow please",
      credentials: CREDS,
    });
    expect(followUp.workflowState).toBe("OPTED_OUT");
    expect(followUp.suppressed).toBe(true);
    expect(llmProvider.generateStructuredJson).not.toHaveBeenCalled();

    // New automated conversation for same customer under brand-1 is suppressed
    const newConv = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-2",
      ndrEventId: "ndr-2",
    });
    expect(newConv.suppressed).toBe(true);
    expect(newConv.conversationId).toBe("");

    // Fail safely if opt-out persistence throws
    optOutRepo.failOnUpsert = true;
    const conv2 = await engine.startConversation({
      brandId: "brand-2",
      shipmentId: "ship-3",
      ndrEventId: "ndr-3",
    });
    const failedStop = await engine.handleCustomerMessage({
      conversationId: conv2.conversationId,
      customerMessage: "STOP",
      credentials: CREDS,
    });
    expect(failedStop.workflowState).toBe("OPTED_OUT");
    expect(failedStop.suppressed).toBe(true);
    expect(llmProvider.generateStructuredJson).not.toHaveBeenCalled();
  });
});
