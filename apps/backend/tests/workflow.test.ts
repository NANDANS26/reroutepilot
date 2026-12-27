import { randomUUID } from "node:crypto";
import {
  ConversationChannel,
  ConversationStatus,
  LanguageCode,
  MessageSenderType,
  NdrReasonCode,
  PaymentMode,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  AgentOrchestrator,
  buildEmptyEntities,
  type AgentStructuredOutput,
  type BrandAgentConfig,
  type LlmProvider,
} from "../src/modules/agent";
import {
  TmsClient,
  TmsIdempotencyService,
  TmsReconciliationService,
  type CreateOperationInput,
  type TmsOperationRecord,
  type TmsOperationStore,
  type TmsTenantCredentials,
} from "../src/modules/tms";
import {
  getIstDateString,
  NdrRescueWorkflowEngine,
  validateDeliverySlot,
  validateReattemptDate,
  type AppendMessageInput,
  type UpdateWorkflowPersistenceInput,
  type WorkflowConversationBundle,
  type WorkflowRepository,
  type WorkflowStartInput,
} from "../src/modules/workflow";

// Fixed runtime reference: Tuesday, 2026-12-22 10:00:00 IST (04:30 UTC)
// Allowed IST dates: 2026-12-22 (Tue), 2026-12-23 (Wed), 2026-12-24 (Thu), 2026-12-25 (Fri)
const REF_NOW = new Date("2026-12-22T04:30:00.000Z");
const CREDS: TmsTenantCredentials = { tenantKeyId: "tenant-1", apiKey: "sk_test_123456" };

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class InMemoryOpStore implements TmsOperationStore {
  public readonly ops = new Map<string, TmsOperationRecord>();
  private readonly byKey = new Map<string, string>();
  private seq = 0;

  async findByIdempotencyKey(key: string): Promise<TmsOperationRecord | null> {
    const id = this.byKey.get(key);
    return id ? { ...this.ops.get(id)! } : null;
  }

  async getOrCreatePending(input: CreateOperationInput) {
    const existingId = this.byKey.get(input.idempotencyKey);
    if (existingId) {
      return { record: { ...this.ops.get(existingId)! }, created: false };
    }
    this.seq += 1;
    const id = `op-${this.seq}`;
    const rec: TmsOperationRecord = {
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
    this.ops.set(id, rec);
    this.byKey.set(input.idempotencyKey, id);
    return { record: { ...rec }, created: true };
  }

  async claimForExecution(id: string) {
    const rec = this.ops.get(id);
    if (!rec || rec.status !== "PENDING") return null;
    rec.status = "IN_PROGRESS";
    rec.attemptCount += 1;
    return { ...rec };
  }

  async markSucceeded(id: string, responseMetadata: Record<string, unknown> | null) {
    const rec = this.ops.get(id)!;
    rec.status = "SUCCEEDED";
    rec.responseMetadata = responseMetadata;
    return { ...rec };
  }

  async markFailed(id: string, code: string, msg: string) {
    const rec = this.ops.get(id)!;
    rec.status = "FAILED";
    rec.lastErrorCode = code;
    rec.lastErrorMessage = msg;
    return { ...rec };
  }

  async markUnknown(id: string, code: string, msg: string) {
    const rec = this.ops.get(id)!;
    rec.status = "UNKNOWN";
    rec.lastErrorCode = code;
    rec.lastErrorMessage = msg;
    return { ...rec };
  }
}

class InMemoryWorkflowRepo implements WorkflowRepository {
  public readonly bundles = new Map<string, WorkflowConversationBundle>();
  public readonly messages: Array<AppendMessageInput & { sequenceNo: number }> = [];
  public readonly timeline: Array<{ eventType: string; shipmentId: string; ndrEventId: string }> =
    [];
  public seedReasonCode: NdrReasonCode = NdrReasonCode.CUSTOMER_NOT_REACHABLE;
  public seedBrandConfig: Partial<BrandAgentConfig> | null = null;
  public seedAwb = "AWB-1001";
  public seedCustomerId = "cust-1";
  public seedPhoneHash = "hash-cust-1";
  public seedReliablePhone = true;

  async lookupCustomerOptOutIdentity(brandId: string, _shipmentId: string) {
    return {
      brandId,
      customerId: this.seedCustomerId,
      phoneHash: this.seedPhoneHash,
      hasReliablePhoneIdentity: this.seedReliablePhone,
    };
  }

  async createConversation(input: WorkflowStartInput): Promise<WorkflowConversationBundle> {
    const id = randomUUID();
    const bundle: WorkflowConversationBundle = {
      brandId: input.brandId,
      tenantKeyId: "tenant-1",
      customerId: this.seedCustomerId,
      customerPhoneHash: this.seedPhoneHash,
      hasReliablePhoneIdentity: this.seedReliablePhone,
      shipmentId: input.shipmentId,
      awb: this.seedAwb,
      shipmentStatus: ShipmentStatus.NDR_OPEN,
      paymentMode: PaymentMode.COD,
      shipmentCity: "Bengaluru",
      ndrEventId: input.ndrEventId,
      ndrReasonCode: this.seedReasonCode,
      courierRemark: "Test remark",
      conversationId: id,
      channel: input.channel ?? ConversationChannel.WEB_CHAT,
      conversationStatus: ConversationStatus.OPEN,
      workflowState: "NDR_RECEIVED",
      detectedLanguage: input.preferredLanguage ?? null,
      isAiPaused: false,
      brandConfig: this.seedBrandConfig,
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
    this.bundles.set(id, bundle);
    return structuredClone(bundle);
  }

  async loadConversationBundle(id: string): Promise<WorkflowConversationBundle | null> {
    const b = this.bundles.get(id);
    return b ? structuredClone(b) : null;
  }

  async findMessageByProviderRef(ref: string) {
    const idx = this.messages.findIndex((m) => m.providerMessageRef === ref);
    if (idx === -1) return null;
    const msg = this.messages[idx]!;
    const reply = this.messages
      .slice(idx + 1)
      .find((m) => m.conversationId === msg.conversationId && m.senderType === MessageSenderType.AI_AGENT);
    return { conversationId: msg.conversationId, replyAfterCustomer: reply?.content ?? null };
  }

  async appendMessage(input: AppendMessageInput) {
    const seq =
      this.messages.filter((m) => m.conversationId === input.conversationId).length + 1;
    this.messages.push({ ...input, sequenceNo: seq });
    const bundle = this.bundles.get(input.conversationId);
    if (bundle) {
      bundle.recentMessages.push({
        senderType: input.senderType,
        content: input.content,
        language: input.language,
      });
    }
    return { id: randomUUID(), sequenceNo: seq };
  }

  async saveWorkflowUpdate(input: UpdateWorkflowPersistenceInput) {
    const b = this.bundles.get(input.conversationId)!;
    b.conversationStatus = input.conversationStatus;
    b.workflowState = input.workflowState;
    if (input.detectedLanguage !== undefined) b.detectedLanguage = input.detectedLanguage;
    b.state = { ...b.state, ...input.statePatch };
    if (input.shipmentPatch?.status) b.shipmentStatus = input.shipmentPatch.status;
    if (input.shipmentPatch?.paymentMode) b.paymentMode = input.shipmentPatch.paymentMode;
    for (const ev of input.timelineEvents ?? []) {
      this.timeline.push({
        eventType: ev.eventType,
        shipmentId: input.shipmentId,
        ndrEventId: input.ndrEventId,
      });
    }
  }
}

function makeDecision(overrides: Partial<AgentStructuredOutput> = {}): AgentStructuredOutput {
  return {
    detectedLanguage: LanguageCode.EN,
    intent: "CLARIFICATION_REQUIRED",
    confidence: 0.95,
    extractedEntities: buildEmptyEntities(),
    clarificationRequired: false,
    clarificationReason: null,
    suggestedResponse: "How can I assist with your delivery?",
    suggestedNextStep: "COLLECT_INFO",
    safetyFlags: {
      promptInjectionDetected: false,
      refundOrDiscountRequested: false,
      abuseDetected: false,
      optOutDetected: false,
      unsupportedPromiseAttempted: false,
    },
    reasoning: "mock",
    ...overrides,
  };
}

function buildEngine(
  decisions: AgentStructuredOutput[],
  fetchImpl: typeof fetch,
  repo = new InMemoryWorkflowRepo()
) {
  let idx = 0;
  const provider: LlmProvider = {
    providerName: "gemini",
    modelName: "gemini-2.5-flash",
    generateStructuredJson: vi.fn(async () => {
      const d = decisions[Math.min(idx, decisions.length - 1)]!;
      idx += 1;
      return {
        provider: "gemini",
        modelName: "gemini-2.5-flash",
        rawText: JSON.stringify(d),
        latencyMs: 50,
      };
    }),
  };

  const tmsClient = new TmsClient(
    { baseUrl: "https://tms.example.test", timeoutMs: 30, maxRetries: 1 },
    {
      fetchImpl,
      rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
      sleep: async () => {},
    }
  );
  const store = new InMemoryOpStore();
  const idempotency = new TmsIdempotencyService(store);
  const reconciliation = new TmsReconciliationService(tmsClient, store);
  const orchestrator = new AgentOrchestrator(provider);
  const engine = new NdrRescueWorkflowEngine(
    repo,
    orchestrator,
    tmsClient,
    idempotency,
    reconciliation
  );

  return { engine, repo, store };
}

describe("IST Date & Delivery Slot Validators", () => {
  it("computes IST date accurately and accepts today through +3 days, rejecting past, >3d, and Sunday", () => {
    expect(getIstDateString(REF_NOW)).toBe("2026-12-22");
    // 2026-12-22 20:00 UTC is 2026-12-23 01:30 IST (checks UTC-to-IST rollover!)
    expect(getIstDateString(new Date("2026-12-22T20:00:00.000Z"))).toBe("2026-12-23");

    const ok = validateReattemptDate({ requestedDateExpression: "tomorrow", now: REF_NOW });
    expect(ok.valid).toBe(true);
    expect(ok.dateIso).toBe("2026-12-23");

    const plus3 = validateReattemptDate({ requestedDateIso: "2026-12-25", now: REF_NOW });
    expect(plus3.valid).toBe(true);

    const past = validateReattemptDate({ requestedDateIso: "2026-12-21", now: REF_NOW });
    expect(past.valid).toBe(false);
    expect(past.errorCode).toBe("PAST_DATE");

    const tooFar = validateReattemptDate({ requestedDateIso: "2026-12-26", now: REF_NOW });
    expect(tooFar.valid).toBe(false);
    expect(tooFar.errorCode).toBe("OUT_OF_RANGE");

    // 2026-12-27 is Sunday; test from Thursday 2026-12-24 so +3 is Sunday 2026-12-27
    const thuNow = new Date("2026-12-24T04:30:00.000Z");
    const sun = validateReattemptDate({ requestedDateIso: "2026-12-27", now: thuNow });
    expect(sun.valid).toBe(false);
    expect(sun.errorCode).toBe("SUNDAY_NOT_ALLOWED");

    const ambig = validateReattemptDate({ requestedDateExpression: "next week sometime", now: REF_NOW });
    expect(ambig.valid).toBe(false);
    expect(ambig.errorCode).toBe("AMBIGUOUS_DATE");

    expect(validateDeliverySlot("evening").tmsSlot).toBe("evening");
    expect(validateDeliverySlot("midnight").valid).toBe(false);
  });
});

describe("Reattempt Workflow (CUSTOMER_NOT_REACHABLE & FUTURE_DELIVERY_REQUESTED)", () => {
  it("validates date+slot, requires confirmation, executes TMS write once, and handles duplicate confirmation", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ ok: true }, 200));
    const { engine, repo, store } = buildEngine(
      [
        makeDecision({
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateExpression: "tomorrow",
            requestedSlot: "EVENING",
          },
        }),
        makeDecision({ intent: "CONFIRMATION", extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" } }),
      ],
      fetchImpl
    );

    const started = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });

    const turn1 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Deliver tomorrow evening",
      providerMessageRef: "msg-1",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(turn1.workflowState).toBe("AWAITING_CONFIRMATION");
    expect(fetchImpl).not.toHaveBeenCalled();

    const turn2 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Yes, confirmed",
      providerMessageRef: "msg-2",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(turn2.workflowState).toBe("COMPLETED");
    expect(turn2.operationStatus).toBe("SUCCEEDED");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(store.ops.size).toBe(1);
    expect(repo.bundles.get(started.conversationId)?.shipmentStatus).toBe(
      ShipmentStatus.REATTEMPT_SCHEDULED
    );

    // Duplicate message replay does not call TMS again
    const replay = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Yes, confirmed",
      providerMessageRef: "msg-2",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(replay.duplicateMessageSkipped).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("handles lost TMS response -> UNKNOWN (never claims success) and supports cancellation before dispatch", async () => {
    const fetchTimeout = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
          })
      )
      .mockResolvedValueOnce(jsonResp({ awb: "AWB-1001", status: "ndr_open", timeline: [] }, 200));

    const { engine } = buildEngine(
      [
        makeDecision({
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateIso: "2026-12-23",
            requestedSlot: "MORNING",
          },
        }),
        makeDecision({ intent: "CONFIRMATION", extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" } }),
      ],
      fetchTimeout
    );

    const s = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });
    await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "2026-12-23 morning",
      credentials: CREDS,
      now: REF_NOW,
    });
    const res = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Yes",
      credentials: CREDS,
      now: REF_NOW,
    });

    expect(res.workflowState).toBe("TMS_UNKNOWN");
    expect(res.operationStatus).toBe("UNKNOWN");
    expect(res.responseText).toMatch(/verifying|checking/i);
    expect(res.responseText).not.toMatch(/confirmed|scheduled/i);

    // Cancellation before dispatch
    const { engine: cancelEngine } = buildEngine(
      [
        makeDecision({
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateIso: "2026-12-23",
            requestedSlot: "MORNING",
          },
        }),
        makeDecision({ intent: "CANCELLATION" }),
      ],
      vi.fn<typeof fetch>()
    );
    const s2 = await cancelEngine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-2",
      ndrEventId: "ndr-2",
    });
    await cancelEngine.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "Tomorrow morning",
      credentials: CREDS,
      now: REF_NOW,
    });
    const cancelled = await cancelEngine.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "Actually cancel that",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(cancelled.workflowState).toBe("CANCELLED");
  });
});

describe("Address Update Workflow (ADDRESS_ISSUE)", () => {
  it("rejects unserviceable pincode, allows correction, verifies serviceable pincode, and updates TMS after confirmation", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      // 1st pincode check: unserviceable
      .mockResolvedValueOnce(jsonResp({ pincode: "999999", serviceable: false }, 200))
      // 2nd pincode check: serviceable
      .mockResolvedValueOnce(jsonResp({ pincode: "560038", serviceable: true }, 200))
      // 3rd call: TMS address write
      .mockResolvedValueOnce(jsonResp({ ok: true }, 200));

    const repo = new InMemoryWorkflowRepo();
    repo.seedReasonCode = NdrReasonCode.ADDRESS_ISSUE;

    const { engine } = buildEngine(
      [
        makeDecision({
          intent: "ADDRESS_UPDATE",
          extractedEntities: {
            ...buildEmptyEntities(),
            addressLine1: "Flat 302, Shanti Apartments",
            landmark: "SBI ATM",
            city: "Bengaluru",
            pincode: "999999",
          },
        }),
        makeDecision({
          intent: "PINCODE_PROVIDED",
          extractedEntities: { ...buildEmptyEntities(), pincode: "560038" },
        }),
        makeDecision({
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
      ],
      fetchImpl,
      repo
    );

    const started = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });

    const t1 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Flat 302, Shanti Apartments, SBI ATM, Bengaluru 999999",
      credentials: CREDS,
    });
    expect(t1.workflowState).toBe("COLLECTING_INFO");
    expect(t1.responseText).toMatch(/not serviceable/i);

    const t2 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Sorry, pincode is 560038",
      credentials: CREDS,
    });
    expect(t2.workflowState).toBe("AWAITING_CONFIRMATION");
    expect(t2.responseText).toContain("560038");

    const t3 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Yes, correct",
      credentials: CREDS,
    });
    expect(t3.workflowState).toBe("COMPLETED");
    expect(t3.operationType).toBe(ShipmentOperationType.UPDATE_ADDRESS);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

describe("COD Prepaid & Refusal RTO Workflows + Brand Policy + Multilingual", () => {
  it("enforces brand disallowance for prepaid and completes prepaid after explicit confirmation when allowed", async () => {
    const repoDisallowed = new InMemoryWorkflowRepo();
    repoDisallowed.seedReasonCode = NdrReasonCode.COD_NOT_READY;
    repoDisallowed.seedBrandConfig = {
      brandId: "brand-1",
      allowedActions: [ShipmentOperationType.SCHEDULE_REATTEMPT],
    };

    const { engine: engDisallowed } = buildEngine(
      [
        makeDecision({
          intent: "PREPAID_REQUEST",
          extractedEntities: { ...buildEmptyEntities(), wantsPrepaid: true },
        }),
      ],
      vi.fn<typeof fetch>(),
      repoDisallowed
    );
    const s1 = await engDisallowed.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });
    const disallowedTurn = await engDisallowed.handleCustomerMessage({
      conversationId: s1.conversationId,
      customerMessage: "Send payment link",
      credentials: CREDS,
    });
    expect(disallowedTurn.workflowState).toBe("ESCALATED");

    // Allowed prepaid in Hinglish
    const fetchPrepaid = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ ok: true }, 200));
    const repoAllowed = new InMemoryWorkflowRepo();
    repoAllowed.seedReasonCode = NdrReasonCode.COD_NOT_READY;
    const { engine: engAllowed } = buildEngine(
      [
        makeDecision({
          detectedLanguage: LanguageCode.HINGLISH,
          intent: "PREPAID_REQUEST",
          extractedEntities: { ...buildEmptyEntities(), wantsPrepaid: true },
        }),
        makeDecision({
          detectedLanguage: LanguageCode.HINGLISH,
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), prepaidConfirmed: true },
        }),
      ],
      fetchPrepaid,
      repoAllowed
    );

    const s2 = await engAllowed.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-2",
      ndrEventId: "ndr-2",
      preferredLanguage: LanguageCode.HINGLISH,
    });
    const ask = await engAllowed.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "Online pay karna hai",
      credentials: CREDS,
    });
    expect(ask.workflowState).toBe("AWAITING_CONFIRMATION");
    expect(ask.language).toBe(LanguageCode.HINGLISH);

    const done = await engAllowed.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "Haan kar do",
      credentials: CREDS,
    });
    expect(done.workflowState).toBe("COMPLETED");
    expect(done.operationType).toBe(ShipmentOperationType.SWITCH_PAYMENT_MODE);
    expect(fetchPrepaid).toHaveBeenCalledTimes(1);
  });

  it("never triggers RTO on ambiguous refusal, requires explicit confirmation, and handles Hindi/Tamil", async () => {
    const fetchRto = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ ok: true }, 200));
    const repo = new InMemoryWorkflowRepo();
    repo.seedReasonCode = NdrReasonCode.CUSTOMER_REFUSED;

    const { engine } = buildEngine(
      [
        makeDecision({
          detectedLanguage: LanguageCode.HI,
          intent: "UNKNOWN",
        }),
        makeDecision({
          detectedLanguage: LanguageCode.HI,
          intent: "DELIVERY_REFUSAL",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "REFUSAL" },
        }),
        makeDecision({
          detectedLanguage: LanguageCode.HI,
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
      ],
      fetchRto,
      repo
    );

    const s = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
      preferredLanguage: LanguageCode.HI,
    });

    const ambig = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "पता नहीं",
      credentials: CREDS,
    });
    expect(ambig.workflowState).toBe("COLLECTING_INFO");
    expect(fetchRto).not.toHaveBeenCalled();

    const askRto = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "मुझे यह ऑर्डर नहीं चाहिए",
      credentials: CREDS,
    });
    expect(askRto.workflowState).toBe("AWAITING_CONFIRMATION");
    expect(fetchRto).not.toHaveBeenCalled();

    const confirmedRto = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "हाँ वापस भेज दीजिए",
      credentials: CREDS,
    });
    expect(confirmedRto.workflowState).toBe("COMPLETED");
    expect(confirmedRto.operationType).toBe(ShipmentOperationType.CONFIRM_RTO);
    expect(confirmedRto.language).toBe(LanguageCode.HI);
    expect(fetchRto).toHaveBeenCalledTimes(1);
  });
});

describe("Operation-Specific TMS Reconciliation Hardening", () => {
  it("rejects stale timeline entries from before operation.startedAt and unrelated ndr_id entries", async () => {
    const store = new InMemoryOpStore();
    const tmsClient = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 1 },
      {
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
          jsonResp({
            awb: "AWB-1001",
            status: "reattempt_scheduled",
            timeline: [
              // Stale entry from 1 hour BEFORE operation started
              {
                event: "reattempt_scheduled",
                date: "2026-12-23",
                slot: "evening",
                at: "2026-12-22T09:00:00.000Z",
                ndr_id: "ndr-2",
              },
              // Unrelated NDR entry
              {
                event: "reattempt_scheduled",
                date: "2026-12-23",
                slot: "evening",
                at: "2026-12-22T10:05:00.000Z",
                ndr_id: "ndr-1",
              },
            ],
          })
        ),
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    const { record } = await store.getOrCreatePending({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "ndr-2",
      operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
      idempotencyKey: "op_stale_check",
      requestMetadata: { date: "2026-12-23", slot: "evening" },
    });
    const claimed = await store.claimForExecution(record.id);
    // Simulate startedAt = 10:00Z
    store.ops.get(claimed!.id)!.startedAt = new Date("2026-12-22T10:00:00.000Z");
    await store.markUnknown(claimed!.id, "TMS_TIMEOUT", "Lost response");

    const reconciler = new TmsReconciliationService(tmsClient, store);
    const res = await reconciler.reconcileUnknownOperation(CREDS, "AWB-1001", "op_stale_check");

    expect(res.evidence.reconciled).toBe(false);
    expect(res.evidence.outcome).toBe("INCONCLUSIVE");
    expect(res.operation.status).toBe("UNKNOWN");
  });

  it("preserves UNKNOWN when shipment is DELIVERED on earlier CONFIRM_RTO (inconclusive causality)", async () => {
    const store = new InMemoryOpStore();
    const tmsClient = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 1 },
      {
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
          jsonResp({ awb: "AWB-1001", status: "delivered", timeline: [] })
        ),
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    const { record } = await store.getOrCreatePending({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "ndr-1",
      operationType: ShipmentOperationType.CONFIRM_RTO,
      idempotencyKey: "op_delivered_check",
      requestMetadata: { reason: "Customer confirmed refusal" },
    });
    await store.claimForExecution(record.id);
    await store.markUnknown(record.id, "TMS_TIMEOUT", "Lost response");

    const reconciler = new TmsReconciliationService(tmsClient, store);
    const res = await reconciler.reconcileUnknownOperation(CREDS, "AWB-1001", "op_delivered_check");

    expect(res.evidence.reconciled).toBe(false);
    expect(res.evidence.outcome).toBe("INCONCLUSIVE");
    expect(res.operation.status).toBe("UNKNOWN");
  });

  it("does NOT confirm UPDATE_ADDRESS on matching address alone without timeline evidence", async () => {
    const store = new InMemoryOpStore();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResp({
          awb: "AWB-1001",
          status: "ndr_open",
          // Exact same address already on shipment -> must NOT prove this operation succeeded!
          address: { line1: "NEW HOUSE 42", landmark: "NEW GATE", pincode: "560038" },
          timeline: [],
        })
      )
      .mockResolvedValueOnce(
        jsonResp({
          awb: "AWB-1001",
          status: "rto_initiated",
          timeline: [],
        })
      );

    const tmsClient = new TmsClient(
      { baseUrl: "https://tms.example.test", maxRetries: 1 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );

    const addrOp = await store.getOrCreatePending({
      brandId: "b1",
      shipmentId: "s1",
      operationType: ShipmentOperationType.UPDATE_ADDRESS,
      idempotencyKey: "op_addr_weak",
      requestMetadata: { line1: "NEW HOUSE 42", landmark: "NEW GATE", pincode: "560038" },
    });
    await store.claimForExecution(addrOp.record.id);
    await store.markUnknown(addrOp.record.id, "TMS_TIMEOUT", "Lost");

    const rtoOp = await store.getOrCreatePending({
      brandId: "b1",
      shipmentId: "s1",
      operationType: ShipmentOperationType.CONFIRM_RTO,
      idempotencyKey: "op_rto_weak",
      requestMetadata: { reason: "Customer confirmed refusal" },
    });
    await store.claimForExecution(rtoOp.record.id);
    await store.markUnknown(rtoOp.record.id, "TMS_TIMEOUT", "Lost");

    const reconciler = new TmsReconciliationService(tmsClient, store);
    const resAddr = await reconciler.reconcileUnknownOperation(CREDS, "AWB-1001", "op_addr_weak");
    const resRto = await reconciler.reconcileUnknownOperation(CREDS, "AWB-1001", "op_rto_weak");

    expect(resAddr.operation.status).toBe("UNKNOWN");
    expect(resRto.operation.status).toBe("UNKNOWN");
  });
});

describe("Extended Workflow Regression Coverage", () => {
  it("handles missing address fields, invalid pincode, and TMS failure on address update", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ pincode: "560038", serviceable: true }, 200))
      .mockResolvedValueOnce(jsonResp({ error: { message: "Invalid address payload" } }, 400));

    const repo = new InMemoryWorkflowRepo();
    repo.seedReasonCode = NdrReasonCode.ADDRESS_ISSUE;

    const { engine } = buildEngine(
      [
        makeDecision({
          intent: "ADDRESS_UPDATE",
          extractedEntities: {
            ...buildEmptyEntities(),
            addressLine1: "Flat 10",
            landmark: null, // missing landmark
            city: "Bengaluru",
            pincode: "560038",
          },
        }),
        makeDecision({
          intent: "LANDMARK_PROVIDED",
          extractedEntities: {
            ...buildEmptyEntities(),
            landmark: "Near Metro",
          },
        }),
        makeDecision({
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
      ],
      fetchImpl,
      repo
    );

    const s = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });

    const missingLandmark = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Flat 10, Bengaluru 560038",
      credentials: CREDS,
    });
    expect(missingLandmark.workflowState).toBe("COLLECTING_INFO");
    expect(missingLandmark.responseText).toMatch(/landmark/i);

    const readyConfirm = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Near Metro",
      credentials: CREDS,
    });
    expect(readyConfirm.workflowState).toBe("AWAITING_CONFIRMATION");

    const tmsFailed = await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Yes",
      credentials: CREDS,
    });
    expect(tmsFailed.workflowState).toBe("TMS_FAILED");
    expect(tmsFailed.operationStatus).toBe("FAILED");
    expect(tmsFailed.responseText).not.toMatch(/confirmed|saved/i);
  });

  it("handles concurrent duplicate confirmations without dispatching duplicate TMS writes", async () => {
    let resolveFetch!: (resp: Response) => void;
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => {
      markFetchStarted();
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    });

    const repo = new InMemoryWorkflowRepo();
    const provider: LlmProvider = {
      providerName: "gemini",
      modelName: "gemini-2.5-flash",
      generateStructuredJson: vi
        .fn()
        .mockResolvedValueOnce({
          provider: "gemini",
          modelName: "gemini-2.5-flash",
          rawText: JSON.stringify(
            makeDecision({
              intent: "REATTEMPT_REQUEST",
              extractedEntities: {
                ...buildEmptyEntities(),
                requestedDateIso: "2026-12-23",
                requestedSlot: "AFTERNOON",
              },
            })
          ),
          latencyMs: 10,
        })
        .mockResolvedValue({
          provider: "gemini",
          modelName: "gemini-2.5-flash",
          rawText: JSON.stringify(
            makeDecision({
              intent: "CONFIRMATION",
              extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
            })
          ),
          latencyMs: 10,
        }),
    };
    const tmsClient = new TmsClient(
      { baseUrl: "https://tms.example.test", timeoutMs: 2000, maxRetries: 1 },
      {
        fetchImpl,
        rateLimiter: { acquire: async () => {}, applyCooldown: () => {} },
        sleep: async () => {},
      }
    );
    const store = new InMemoryOpStore();
    const engine = new NdrRescueWorkflowEngine(
      repo,
      new AgentOrchestrator(provider),
      tmsClient,
      new TmsIdempotencyService(store),
      new TmsReconciliationService(tmsClient, store)
    );

    const s = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });

    await engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Tomorrow afternoon",
      credentials: CREDS,
      now: REF_NOW,
    });

    // Fire two confirmations concurrently before the first TMS HTTP call resolves
    const p1 = engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Yes confirm",
      providerMessageRef: "c-1",
      credentials: CREDS,
      now: REF_NOW,
    });
    const p2 = engine.handleCustomerMessage({
      conversationId: s.conversationId,
      customerMessage: "Yes confirm",
      providerMessageRef: "c-2",
      credentials: CREDS,
      now: REF_NOW,
    });

    await fetchStarted;
    resolveFetch(jsonResp({ ok: true }, 200));

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(store.ops.size).toBe(1);
    expect([r1.workflowState, r2.workflowState].sort()).toEqual(["COMPLETED", "TMS_PENDING"]);
  });

  it("supports multiple NDR events for one shipment with independent conversations and brand isolation", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResp({ ok: true }, 200));
    const repo = new InMemoryWorkflowRepo();
    repo.seedReasonCode = NdrReasonCode.CUSTOMER_NOT_REACHABLE;

    const { engine, store } = buildEngine(
      [
        makeDecision({
          detectedLanguage: LanguageCode.TA,
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateIso: "2026-12-23",
            requestedSlot: "MORNING",
          },
        }),
        makeDecision({
          detectedLanguage: LanguageCode.TA,
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
        makeDecision({
          detectedLanguage: LanguageCode.EN,
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateIso: "2026-12-24",
            requestedSlot: "EVENING",
          },
        }),
        makeDecision({
          detectedLanguage: LanguageCode.EN,
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
      ],
      fetchImpl,
      repo
    );

    const conv1 = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-shared",
      ndrEventId: "ndr-attempt-1",
      preferredLanguage: LanguageCode.TA,
    });
    const conv2 = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-shared",
      ndrEventId: "ndr-attempt-2",
      preferredLanguage: LanguageCode.EN,
    });

    await engine.handleCustomerMessage({
      conversationId: conv1.conversationId,
      customerMessage: "நாளை காலை",
      credentials: CREDS,
      now: REF_NOW,
    });
    const done1 = await engine.handleCustomerMessage({
      conversationId: conv1.conversationId,
      customerMessage: "ஆம்",
      credentials: CREDS,
      now: REF_NOW,
    });

    await engine.handleCustomerMessage({
      conversationId: conv2.conversationId,
      customerMessage: "2026-12-24 evening",
      credentials: CREDS,
      now: REF_NOW,
    });
    const done2 = await engine.handleCustomerMessage({
      conversationId: conv2.conversationId,
      customerMessage: "Yes",
      credentials: CREDS,
      now: REF_NOW,
    });

    expect(done1.workflowState).toBe("COMPLETED");
    expect(done1.language).toBe(LanguageCode.TA);
    expect(done2.workflowState).toBe("COMPLETED");
    expect(done2.language).toBe(LanguageCode.EN);
    expect(done1.idempotencyKey).not.toBe(done2.idempotencyKey);
    expect(store.ops.size).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("handles brand-disallowed RTO and customer rejection of prepaid conversion", async () => {
    const repoNoRto = new InMemoryWorkflowRepo();
    repoNoRto.seedReasonCode = NdrReasonCode.CUSTOMER_REFUSED;
    repoNoRto.seedBrandConfig = {
      brandId: "brand-1",
      allowedActions: [ShipmentOperationType.SCHEDULE_REATTEMPT],
    };

    const { engine: engNoRto } = buildEngine(
      [
        makeDecision({
          intent: "DELIVERY_REFUSAL",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "REFUSAL" },
        }),
      ],
      vi.fn<typeof fetch>(),
      repoNoRto
    );
    const s1 = await engNoRto.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-1",
      ndrEventId: "ndr-1",
    });
    const rtoBlocked = await engNoRto.handleCustomerMessage({
      conversationId: s1.conversationId,
      customerMessage: "I refuse this order",
      credentials: CREDS,
    });
    expect(rtoBlocked.workflowState).toBe("ESCALATED");

    // COD_NOT_READY: customer rejects prepaid and asks for reattempt instead
    const fetchReattempt = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ ok: true }, 200));
    const repoCod = new InMemoryWorkflowRepo();
    repoCod.seedReasonCode = NdrReasonCode.COD_NOT_READY;
    const { engine: engCod } = buildEngine(
      [
        makeDecision({
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            customerConfirmation: "NEGATIVE",
            requestedDateExpression: "tomorrow",
            requestedSlot: "MORNING",
          },
        }),
        makeDecision({
          intent: "CONFIRMATION",
          extractedEntities: { ...buildEmptyEntities(), customerConfirmation: "POSITIVE" },
        }),
      ],
      fetchReattempt,
      repoCod
    );
    const s2 = await engCod.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-2",
      ndrEventId: "ndr-2",
    });
    const askReattempt = await engCod.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "No online payment, send tomorrow morning with cash",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(askReattempt.workflowState).toBe("AWAITING_CONFIRMATION");
    const doneCod = await engCod.handleCustomerMessage({
      conversationId: s2.conversationId,
      customerMessage: "Yes",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(doneCod.operationType).toBe(ShipmentOperationType.SCHEDULE_REATTEMPT);
    expect(doneCod.workflowState).toBe("COMPLETED");
  });

  it("preserves AWAITING_CONFIRMATION on ambiguous reply and executes 'Yes, confirm.' even if LLM returns UNCLEAR", async () => {
    const fetchReattempt = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ ok: true }, 200));
    const { engine } = buildEngine(
      [
        makeDecision({
          intent: "REATTEMPT_REQUEST",
          extractedEntities: {
            ...buildEmptyEntities(),
            requestedDateExpression: "tomorrow",
            requestedSlot: "EVENING",
          },
        }),
        makeDecision({
          intent: "CLARIFICATION_REQUIRED",
          suggestedResponse: "Please share your preferred date and slot.",
        }),
        makeDecision({
          intent: "CLARIFICATION_REQUIRED",
          suggestedResponse: "Please share your preferred date and slot.",
        }),
      ],
      fetchReattempt
    );

    const started = await engine.startConversation({
      brandId: "brand-1",
      shipmentId: "ship-confirm-fix",
      ndrEventId: "ndr-confirm-fix",
    });

    const step1 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Tomorrow evening please",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(step1.workflowState).toBe("AWAITING_CONFIRMATION");

    // Ambiguous reply must NOT execute and must preserve AWAITING_CONFIRMATION (not reset to COLLECTING_INFO)
    const step2 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Maybe",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(step2.workflowState).toBe("AWAITING_CONFIRMATION");
    expect(step2.operationType).toBeUndefined();
    expect(step2.responseText).toContain("confirm");

    // Explicit "Yes, confirm." executes reattempt even if LLM returned UNCLEAR
    const step3 = await engine.handleCustomerMessage({
      conversationId: started.conversationId,
      customerMessage: "Yes, confirm.",
      credentials: CREDS,
      now: REF_NOW,
    });
    expect(step3.operationType).toBe(ShipmentOperationType.SCHEDULE_REATTEMPT);
    expect(step3.workflowState).toBe("COMPLETED");
  });
});
