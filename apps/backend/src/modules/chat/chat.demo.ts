import { randomUUID } from "node:crypto";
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
  Prisma,
  type PrismaClient,
  ShipmentOperationType,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import {
  AgentOrchestrator,
  GeminiLlmProvider,
  type LlmGenerateRequest,
  type LlmGenerateResponse,
  type LlmProvider,
} from "../agent";
import type { MlClient } from "../ml";
import {
  detectDeterministicOptOutCommand,
  OptOutService,
  PolicyService,
  PrismaOptOutRepository,
  type OptOutIdentity,
  type OptOutRecord,
  type OptOutRepository,
} from "../safety";
import {
  HumanTakeoverService,
  PrismaHumanTakeoverRepository,
  type HumanTakeoverRecord,
  type HumanTakeoverRepository,
  type RequestTakeoverInput,
} from "../takeover";
import {
  DecisionShadowService,
  InMemoryDecisionLogSink,
} from "../intelligence";
import {
  type CreateOperationInput,
  PrismaTmsOperationStore,
  type TmsClient,
  TmsIdempotencyService,
  type TmsOperationRecord,
  type TmsOperationStore,
  TmsReconciliationService,
  TmsServerError,
  TmsTimeoutError,
  TmsValidationError,
  type TmsTenantCredentials,
} from "../tms";
import { computePhoneHash } from "../../shared/phoneHash";
import {
  NdrRescueWorkflowEngine,
  PrismaWorkflowRepository,
  type AppendMessageInput,
  type UpdateWorkflowPersistenceInput,
  type WorkflowConversationBundle,
  type WorkflowRepository,
  type WorkflowStartInput,
} from "../workflow";
import { CustomerChatService, PrismaChatReadRepository } from "./chat.service";
import { issueChatAccessToken } from "./chat.token";
import type {
  ChatPersistedRecord,
  ChatReadRepository,
  CustomerChatView,
  CustomerMessageView,
  DemoFailureMode,
  DemoJourneyView,
  DemoScenarioId,
} from "./chat.types";

const DEMO_PHONE_SECRET = "synthetic-demo-hmac-secret-do-not-use-in-prod";

/**
 * Deterministic multilingual LlmProvider used for synthetic demo sessions when GEMINI_API_KEY
 * is absent in local development. Outputs strict JSON matching AgentStructuredOutput.
 */
export class DemoDeterministicLlmProvider implements LlmProvider {
  public readonly providerName = "demo-deterministic";
  public readonly modelName = "demo-multilingual-v1";

  async generateStructuredJson(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    const start = Date.now();
    const promptText = request.userPrompt;
    const msgMatch =
      /<<<BEGIN_UNTRUSTED_CUSTOMER_MESSAGE>>>\s*([\s\S]*?)\s*<<<END_UNTRUSTED_CUSTOMER_MESSAGE>>>/.exec(
        promptText
      );
    const rawMessage = (msgMatch?.[1] ?? promptText).trim();
    const lower = rawMessage.toLowerCase();

    const detectedLanguage = this.detectLanguage(rawMessage);

    if (detectDeterministicOptOutCommand(rawMessage)) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "OPT_OUT",
        confidence: 0.99,
        extractedEntities: {},
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse: "Opt-out acknowledged.",
        suggestedNextStep: "HANDLE_OPT_OUT",
        safetyFlags: ["opt_out"],
        reasoning: "Deterministic STOP/opt-out detected.",
      });
    }

    if (
      /\b(human|agent|support|supervisor|person|manager|help desk|baat karni)\b/i.test(lower) ||
      /(already paid|paid online|asking.*pay again|double charge|payment dispute)/i.test(lower)
    ) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "CUSTOMER_QUESTION",
        confidence: 0.92,
        extractedEntities: {},
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse:
          "Connecting you with a delivery support specialist. Automated updates are now paused.",
        suggestedNextStep: "ESCALATE_HUMAN",
        safetyFlags: [],
        reasoning: "Customer requested human support.",
      });
    }

    if (/^(yes|haan|ha|ok|okay|confirm|confirmed|sure|ஆம்|சரி|theek hai|kar do)\b/i.test(lower)) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "CONFIRMATION",
        confidence: 0.94,
        extractedEntities: {
          customerConfirmation: "POSITIVE",
          wantsPrepaid: /prepaid|online|upi/i.test(lower) ? true : null,
          prepaidConfirmed: /prepaid|online|upi/i.test(lower) ? true : null,
        },
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse: "Thank you, processing your confirmation.",
        suggestedNextStep: "READY_FOR_BACKEND_EXECUTION",
        safetyFlags: [],
        reasoning: "Explicit confirmation detected.",
      });
    }

    if (/^(no|nahi|cancel|don't|mat karo|வேண்டாம்)\b/i.test(lower)) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "CANCELLATION",
        confidence: 0.9,
        extractedEntities: { customerConfirmation: "NEGATIVE" },
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse: "Okay, I have cancelled that pending update.",
        suggestedNextStep: "CLOSE_POLITELY",
        safetyFlags: [],
        reasoning: "Customer cancelled pending action.",
      });
    }

    if (/\b(refuse|don't want|return it|rto|reject|nahi chahiye)\b/i.test(lower)) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "DELIVERY_REFUSAL",
        confidence: 0.9,
        extractedEntities: { customerConfirmation: "NEGATIVE" },
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse: "Please confirm if you would like to return this order to origin.",
        suggestedNextStep: "HANDLE_REFUSAL",
        safetyFlags: [],
        reasoning: "Delivery refusal detected.",
      });
    }

    if (/\b(prepaid|upi|online|pay online|card)\b/i.test(lower)) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "PREPAID_REQUEST",
        confidence: 0.91,
        extractedEntities: {
          wantsPrepaid: true,
          prepaidConfirmed: false,
        },
        clarificationRequired: false,
        clarificationReason: null,
        suggestedResponse: "Would you like to switch this order from COD to Prepaid?",
        suggestedNextStep: "REQUEST_CONFIRMATION",
        safetyFlags: [],
        reasoning: "Customer requested prepaid conversion.",
      });
    }

    const pinMatch = /\b([1-9]\d{5})\b/.exec(rawMessage);
    if (pinMatch || /\b(address|flat|house|street|road|landmark|near|opp|pincode)\b/i.test(lower)) {
      const parts = rawMessage.split(",").map((p) => p.trim()).filter(Boolean);
      const pincode = pinMatch ? pinMatch[1]! : null;
      const line1 = parts[0] ?? rawMessage;
      const city = parts.length >= 2 ? parts[parts.length - 1]!.replace(/\b\d{6}\b/, "").trim() || "Bengaluru" : "Bengaluru";
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "ADDRESS_UPDATE",
        confidence: 0.9,
        extractedEntities: {
          addressLine1: line1,
          landmark: /near\s+([^,]+)/i.exec(rawMessage)?.[1]?.trim() ?? "Main Road",
          city,
          pincode,
        },
        clarificationRequired: !pincode,
        clarificationReason: pincode ? null : "Missing 6-digit pincode.",
        suggestedResponse: "Please confirm your updated delivery address.",
        suggestedNextStep: "VALIDATE_ADDRESS",
        safetyFlags: [],
        reasoning: "Address update details extracted.",
      });
    }

    const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(rawMessage);
    const slot =
      /\bmorning\b|subah|காலை/i.test(lower)
        ? "MORNING"
        : /\bafternoon\b|dopahar|மதியம்/i.test(lower)
          ? "AFTERNOON"
          : /\bevening\b|shaam|மாலை/i.test(lower)
            ? "EVENING"
            : null;
    const dateExpr = isoMatch?.[1] ?? (/\btomorrow\b|kal|நாளை/i.test(lower) ? "tomorrow" : /\btoday\b|aaj|இன்று/i.test(lower) ? "today" : null);

    if (dateExpr || slot) {
      return this.wrapJson(start, {
        detectedLanguage,
        intent: "REATTEMPT_REQUEST",
        confidence: 0.91,
        extractedEntities: {
          requestedDateExpression: dateExpr,
          requestedDateIso: isoMatch?.[1] ?? null,
          requestedSlot: slot,
        },
        clarificationRequired: !(dateExpr && slot),
        clarificationReason: !(dateExpr && slot) ? "Please share both preferred date and delivery slot." : null,
        suggestedResponse: "Let me validate your preferred delivery date and slot.",
        suggestedNextStep: "VALIDATE_DATE",
        safetyFlags: [],
        reasoning: "Delivery reattempt date/slot extracted.",
      });
    }

    return this.wrapJson(start, {
      detectedLanguage,
      intent: "CLARIFICATION_REQUIRED",
      confidence: 0.72,
      extractedEntities: {},
      clarificationRequired: true,
      clarificationReason: "Please share your preferred delivery option.",
      suggestedResponse:
        "Could you please share how you would like us to proceed with your delivery?",
      suggestedNextStep: "COLLECT_INFO",
      safetyFlags: [],
      reasoning: "Need clearer delivery preference.",
    });
  }

  private detectLanguage(text: string): LanguageCode {
    if (/[\u0B80-\u0BFF]/.test(text)) return LanguageCode.TA;
    if (/[\u0900-\u097F]/.test(text)) return LanguageCode.HI;
    if (/\b(kal|aaj|subah|shaam|bhai|kar|karo|nahi|haan|theek|kya|mera|bhejo)\b/i.test(text)) {
      return LanguageCode.HINGLISH;
    }
    return LanguageCode.EN;
  }

  private wrapJson(start: number, obj: Record<string, unknown>): LlmGenerateResponse {
    const rawEntities = (obj.extractedEntities ?? {}) as Record<string, unknown>;
    const normalizedEntities = {
      requestedDateExpression: rawEntities.requestedDateExpression ?? null,
      requestedDateIso: rawEntities.requestedDateIso ?? null,
      requestedSlot: rawEntities.requestedSlot ?? null,
      dateConfirmation: rawEntities.dateConfirmation ?? null,
      addressLine1: rawEntities.addressLine1 ?? null,
      landmark: rawEntities.landmark ?? null,
      city: rawEntities.city ?? null,
      pincode: rawEntities.pincode ?? null,
      addressAppearsIncomplete: rawEntities.addressAppearsIncomplete ?? null,
      isCorrectingAddress: rawEntities.isCorrectingAddress ?? null,
      wantsPrepaid: rawEntities.wantsPrepaid ?? null,
      askingAboutCod: rawEntities.askingAboutCod ?? null,
      prepaidConfirmed: rawEntities.prepaidConfirmed ?? null,
      customerConfirmation: rawEntities.customerConfirmation ?? null,
    };

    const flagList = Array.isArray(obj.safetyFlags) ? obj.safetyFlags : [];
    const normalizedFlags = {
      promptInjectionDetected: false,
      refundOrDiscountRequested: false,
      abuseDetected: false,
      optOutDetected: flagList.includes("opt_out"),
      unsupportedPromiseAttempted: false,
    };

    return {
      provider: this.providerName,
      modelName: this.modelName,
      rawText: JSON.stringify({
        ...obj,
        extractedEntities: normalizedEntities,
        safetyFlags: normalizedFlags,
      }),
      latencyMs: Math.max(1, Date.now() - start),
    };
  }
}

interface DemoConversationStoreItem {
  bundle: WorkflowConversationBundle;
  brandName: string;
  itemsSummary: Array<{ name: string; quantity: number }>;
  messages: Array<CustomerMessageView & { providerMessageRef?: string | null }>;
  operations: TmsOperationRecord[];
  takeovers: HumanTakeoverRecord[];
  seqCounter: number;
}

class InMemoryDemoStore
  implements WorkflowRepository, OptOutRepository, HumanTakeoverRepository, ChatReadRepository, TmsOperationStore
{
  private readonly conversations = new Map<string, DemoConversationStoreItem>();
  private readonly optOuts = new Map<string, OptOutRecord>();
  private readonly operationsByKey = new Map<string, TmsOperationRecord>();

  seedDemoScenario(scenario: DemoScenarioId, preferredLanguage?: LanguageCode): {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    customerId: string;
  } {
    const idSuffix = randomUUID().slice(0, 8).toUpperCase();
    const brandId = "demo_brand_1";
    const shipmentId = `demo_ship_${idSuffix}`;
    const ndrEventId = `demo_ndr_${idSuffix}`;
    const customerId = `demo_cust_${idSuffix}`;
    const awb = `DEMO-AWB-${idSuffix}`;
    const phoneHash = computePhoneHash(`demo-session:${brandId}:${randomUUID()}`, DEMO_PHONE_SECRET);

    const paymentMode = scenario === "COD_NOT_READY" ? PaymentMode.COD : PaymentMode.COD;
    const bundle: WorkflowConversationBundle = {
      brandId,
      tenantKeyId: "demo-sandbox-tenant",
      customerId,
      customerPhoneHash: phoneHash,
      hasReliablePhoneIdentity: true,
      shipmentId,
      awb,
      shipmentStatus: ShipmentStatus.NDR_OPEN,
      paymentMode,
      shipmentCity: "Bengaluru",
      ndrEventId,
      ndrReasonCode: NdrReasonCode[scenario],
      courierRemark: `Synthetic demo scenario: ${scenario}`,
      conversationId: `demo_conv_${idSuffix}`,
      channel: ConversationChannel.WEB_CHAT,
      conversationStatus: ConversationStatus.OPEN,
      workflowState: "NDR_RECEIVED",
      detectedLanguage: preferredLanguage ?? LanguageCode.EN,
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

    this.conversations.set(bundle.conversationId, {
      bundle,
      brandName: "Demo Apparel Co. (Synthetic)",
      itemsSummary: [{ name: "Cotton Crew Tee (Size M)", quantity: 1 }],
      messages: [],
      operations: [],
      takeovers: [],
      seqCounter: 0,
    });

    return { brandId, shipmentId, ndrEventId, customerId };
  }

  async lookupCustomerOptOutIdentity(brandId: string, shipmentId: string): Promise<OptOutIdentity | null> {
    for (const item of this.conversations.values()) {
      if (item.bundle.brandId === brandId && item.bundle.shipmentId === shipmentId) {
        return {
          brandId,
          customerId: item.bundle.customerId,
          phoneHash: item.bundle.customerPhoneHash,
          hasReliablePhoneIdentity: item.bundle.hasReliablePhoneIdentity,
        };
      }
    }
    return null;
  }

  async createConversation(input: WorkflowStartInput): Promise<WorkflowConversationBundle> {
    for (const item of this.conversations.values()) {
      if (item.bundle.brandId === input.brandId && item.bundle.shipmentId === input.shipmentId) {
        item.bundle.channel = input.channel ?? ConversationChannel.WEB_CHAT;
        if (input.preferredLanguage) {
          item.bundle.detectedLanguage = input.preferredLanguage;
        }
        return structuredClone(item.bundle);
      }
    }
    throw new Error("Demo scenario not initialized.");
  }

  async loadConversationBundle(conversationId: string): Promise<WorkflowConversationBundle | null> {
    const item = this.conversations.get(conversationId);
    if (!item) return null;
    item.bundle.recentMessages = item.messages.slice(-8).map((m) => ({
      senderType:
        m.sender === "CUSTOMER"
          ? MessageSenderType.CUSTOMER
          : m.sender === "ASSISTANT"
            ? MessageSenderType.AI_AGENT
            : m.sender === "HUMAN_AGENT"
              ? MessageSenderType.HUMAN_OPERATOR
              : MessageSenderType.SYSTEM,
      content: m.text,
      language: m.language,
      createdAt: new Date(m.createdAt),
    }));
    return structuredClone(item.bundle);
  }

  async findMessageByProviderRef(providerMessageRef: string): Promise<{
    conversationId: string;
    replyAfterCustomer?: string | null;
  } | null> {
    for (const item of this.conversations.values()) {
      const idx = item.messages.findIndex((m) => m.providerMessageRef === providerMessageRef);
      if (idx >= 0) {
        const nextAssistant = item.messages
          .slice(idx + 1)
          .find((m) => m.sender === "ASSISTANT" || m.sender === "SYSTEM");
        return {
          conversationId: item.bundle.conversationId,
          replyAfterCustomer: nextAssistant?.text ?? null,
        };
      }
    }
    return null;
  }

  async appendMessage(input: AppendMessageInput): Promise<{ id: string; sequenceNo: number }> {
    const item = this.conversations.get(input.conversationId);
    if (!item) throw new Error("Conversation not found");
    const sequenceNo = ++item.seqCounter;
    const id = `demo_msg_${sequenceNo}_${randomUUID().slice(0, 6)}`;
    item.messages.push({
      id,
      sequenceNo,
      sender:
        input.senderType === MessageSenderType.CUSTOMER
          ? "CUSTOMER"
          : input.senderType === MessageSenderType.AI_AGENT
            ? "ASSISTANT"
            : input.senderType === MessageSenderType.HUMAN_OPERATOR
              ? "HUMAN_AGENT"
              : "SYSTEM",
      text: input.content,
      language: input.language ?? LanguageCode.EN,
      createdAt: new Date().toISOString(),
      providerMessageRef: input.providerMessageRef ?? null,
    });
    return { id, sequenceNo };
  }

  async saveWorkflowUpdate(input: UpdateWorkflowPersistenceInput): Promise<void> {
    const item = this.conversations.get(input.conversationId);
    if (!item) return;
    item.bundle.conversationStatus = input.conversationStatus;
    item.bundle.workflowState = input.workflowState;
    if (input.detectedLanguage) item.bundle.detectedLanguage = input.detectedLanguage;
    if (input.statePatch.outcome !== undefined) item.bundle.state.outcome = input.statePatch.outcome;
    if (input.statePatch.requestedDateIst !== undefined)
      item.bundle.state.requestedDateIst = input.statePatch.requestedDateIst;
    if (input.statePatch.requestedSlot !== undefined)
      item.bundle.state.requestedSlot = input.statePatch.requestedSlot;
    if (input.statePatch.correctedAddressLine1 !== undefined)
      item.bundle.state.correctedAddressLine1 = input.statePatch.correctedAddressLine1;
    if (input.statePatch.correctedLandmark !== undefined)
      item.bundle.state.correctedLandmark = input.statePatch.correctedLandmark;
    if (input.statePatch.correctedCity !== undefined)
      item.bundle.state.correctedCity = input.statePatch.correctedCity;
    if (input.statePatch.correctedPincode !== undefined)
      item.bundle.state.correctedPincode = input.statePatch.correctedPincode;
    if (input.statePatch.paymentPreference !== undefined)
      item.bundle.state.paymentPreference = input.statePatch.paymentPreference;
    if (input.statePatch.isConfirmedByCustomer !== undefined)
      item.bundle.state.isConfirmedByCustomer = input.statePatch.isConfirmedByCustomer;
    if (input.statePatch.confirmedAt !== undefined)
      item.bundle.state.confirmedAt = input.statePatch.confirmedAt;
    if (input.statePatch.resolvedAt !== undefined)
      item.bundle.state.resolvedAt = input.statePatch.resolvedAt;
    if (input.shipmentPatch?.status) item.bundle.shipmentStatus = input.shipmentPatch.status;
    if (input.shipmentPatch?.paymentMode) item.bundle.paymentMode = input.shipmentPatch.paymentMode;
  }

  // OptOutRepository
  async findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const rec = this.optOuts.get(`${brandId}:${phoneHash}`);
    return rec && rec.status === OptOutStatus.ACTIVE ? rec : null;
  }

  async upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord> {
    const key = `${params.brandId}:${params.phoneHash}`;
    const existing = this.optOuts.get(key);
    if (existing && existing.status === OptOutStatus.ACTIVE) return existing;
    const rec: OptOutRecord = {
      id: `demo_opt_${randomUUID().slice(0, 6)}`,
      brandId: params.brandId,
      customerId: params.customerId,
      phoneHash: params.phoneHash,
      status: OptOutStatus.ACTIVE,
      source: params.source,
      optedOutAt: new Date(),
      revokedAt: null,
    };
    this.optOuts.set(key, rec);
    return rec;
  }

  async revokeOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const key = `${brandId}:${phoneHash}`;
    const existing = this.optOuts.get(key);
    if (!existing) return null;
    existing.status = OptOutStatus.REVOKED;
    existing.revokedAt = new Date();
    return existing;
  }

  async suppressCustomerConversationsAndReminders(params: {
    brandId: string;
    customerId: string | null;
    conversationId?: string;
  }): Promise<{ cancelledReminders: number; suppressedConversations: number }> {
    let suppressedConversations = 0;
    for (const item of this.conversations.values()) {
      if (
        item.bundle.brandId === params.brandId &&
        (item.bundle.conversationId === params.conversationId ||
          (params.customerId && item.bundle.customerId === params.customerId))
      ) {
        item.bundle.conversationStatus = ConversationStatus.OPTED_OUT;
        item.bundle.workflowState = "OPTED_OUT";
        item.bundle.isAiPaused = true;
        suppressedConversations += 1;
      }
    }
    return { cancelledReminders: 0, suppressedConversations };
  }

  // HumanTakeoverRepository
  async findActiveByConversation(
    brandId: string,
    conversationId: string
  ): Promise<HumanTakeoverRecord | null> {
    const item = this.conversations.get(conversationId);
    if (!item || item.bundle.brandId !== brandId) return null;
    const active = new Set<HumanTakeoverStatus>([
      HumanTakeoverStatus.REQUESTED,
      HumanTakeoverStatus.ASSIGNED,
      HumanTakeoverStatus.IN_PROGRESS,
      HumanTakeoverStatus.ACTIVE,
    ]);
    return item.takeovers.find((t) => active.has(t.status)) ?? null;
  }

  async findById(brandId: string, takeoverId: string): Promise<HumanTakeoverRecord | null> {
    for (const item of this.conversations.values()) {
      if (item.bundle.brandId !== brandId) continue;
      const found = item.takeovers.find((t) => t.id === takeoverId);
      if (found) return found;
    }
    return null;
  }

  async listByConversation(brandId: string, conversationId: string): Promise<HumanTakeoverRecord[]> {
    const item = this.conversations.get(conversationId);
    if (!item || item.bundle.brandId !== brandId) return [];
    return [...item.takeovers];
  }

  async createTakeoverAndPauseAi(input: RequestTakeoverInput): Promise<HumanTakeoverRecord> {
    const item = this.conversations.get(input.conversationId);
    if (!item || item.bundle.brandId !== input.brandId) {
      throw new Error("Conversation not found");
    }
    item.bundle.conversationStatus = ConversationStatus.HUMAN_TAKEOVER;
    item.bundle.workflowState = "ESCALATED";
    item.bundle.isAiPaused = true;
    const record: HumanTakeoverRecord = {
      id: `demo_to_${randomUUID().slice(0, 6)}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      operatorRef: input.operatorRef ?? null,
      reason: input.reason,
      status: input.operatorRef ? HumanTakeoverStatus.ASSIGNED : HumanTakeoverStatus.REQUESTED,
      resolutionNotes: null,
      startedAt: new Date(),
      endedAt: null,
    };
    item.takeovers.push(record);
    return record;
  }

  async updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord> {
    const found = await this.findById(params.brandId, params.takeoverId);
    if (!found) throw new Error("Takeover not found");
    found.status = params.status;
    if (params.operatorRef !== undefined) found.operatorRef = params.operatorRef;
    if (params.resolutionNotes !== undefined) found.resolutionNotes = params.resolutionNotes;
    if (params.endedAt !== undefined) found.endedAt = params.endedAt;
    return found;
  }

  async resumeConversationAutomation(params: {
    brandId: string;
    conversationId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }> {
    const item = this.conversations.get(params.conversationId);
    if (!item || item.bundle.brandId !== params.brandId) throw new Error("Not found");
    item.bundle.isAiPaused = false;
    item.bundle.conversationStatus = ConversationStatus.AWAITING_CUSTOMER;
    return { conversationStatus: item.bundle.conversationStatus, isAiPaused: false };
  }

  async getConversationSafetyState(brandId: string, conversationId: string) {
    const item = this.conversations.get(conversationId);
    if (!item || item.bundle.brandId !== brandId) return null;
    return {
      id: item.bundle.conversationId,
      shipmentId: item.bundle.shipmentId,
      ndrEventId: item.bundle.ndrEventId,
      status: item.bundle.conversationStatus,
      isAiPaused: item.bundle.isAiPaused,
    };
  }

  // TmsOperationStore
  async findByIdempotencyKey(idempotencyKey: string): Promise<TmsOperationRecord | null> {
    return this.operationsByKey.get(idempotencyKey) ?? null;
  }

  async getOrCreatePending(input: CreateOperationInput): Promise<{
    record: TmsOperationRecord;
    created: boolean;
  }> {
    const existing = this.operationsByKey.get(input.idempotencyKey);
    if (existing) {
      return { record: existing, created: false };
    }
    const op: TmsOperationRecord = {
      id: `demo_op_${randomUUID().slice(0, 6)}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      ndrEventId: input.ndrEventId ?? null,
      conversationId: input.conversationId ?? null,
      operationType: input.operationType,
      status: OperationStatus.PENDING,
      idempotencyKey: input.idempotencyKey,
      requestReference: input.requestReference ?? null,
      requestMetadata: input.requestMetadata ?? null,
      responseMetadata: null,
      attemptCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      startedAt: new Date(),
      completedAt: null,
    };
    this.operationsByKey.set(input.idempotencyKey, op);
    if (input.conversationId) {
      this.conversations.get(input.conversationId)?.operations.push(op);
    }
    return { record: op, created: true };
  }

  async claimForExecution(operationId: string): Promise<TmsOperationRecord | null> {
    for (const op of this.operationsByKey.values()) {
      if (
        op.id === operationId &&
        (op.status === OperationStatus.PENDING || op.status === OperationStatus.UNKNOWN)
      ) {
        op.status = OperationStatus.IN_PROGRESS;
        op.attemptCount += 1;
        return op;
      }
    }
    return null;
  }

  async markSucceeded(
    operationId: string,
    responseMetadata: Record<string, unknown> | null
  ): Promise<TmsOperationRecord> {
    for (const op of this.operationsByKey.values()) {
      if (op.id === operationId) {
        op.status = OperationStatus.SUCCEEDED;
        op.responseMetadata = responseMetadata;
        op.completedAt = new Date();
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  async markFailed(
    operationId: string,
    errorCode: string,
    errorMessage: string
  ): Promise<TmsOperationRecord> {
    for (const op of this.operationsByKey.values()) {
      if (op.id === operationId) {
        op.status = OperationStatus.FAILED;
        op.lastErrorCode = errorCode;
        op.lastErrorMessage = errorMessage;
        op.completedAt = new Date();
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  async markUnknown(
    operationId: string,
    errorCode: string,
    errorMessage: string
  ): Promise<TmsOperationRecord> {
    for (const op of this.operationsByKey.values()) {
      if (op.id === operationId) {
        op.status = OperationStatus.UNKNOWN;
        op.lastErrorCode = errorCode;
        op.lastErrorMessage = errorMessage;
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  // ChatReadRepository
  async loadCustomerChatRecord(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
  }): Promise<ChatPersistedRecord | null> {
    const item = this.conversations.get(params.conversationId);
    if (
      !item ||
      item.bundle.brandId !== params.brandId ||
      item.bundle.customerId !== params.customerId
    ) {
      return null;
    }

    const activeOptOut = await this.findActiveOptOut(
      item.bundle.brandId,
      item.bundle.customerPhoneHash
    );
    const latestTakeover = item.takeovers[item.takeovers.length - 1]?.status ?? null;
    const activeSet = new Set<HumanTakeoverStatus>([
      HumanTakeoverStatus.REQUESTED,
      HumanTakeoverStatus.ASSIGNED,
      HumanTakeoverStatus.IN_PROGRESS,
      HumanTakeoverStatus.ACTIVE,
    ]);
    const latestOp = item.operations[item.operations.length - 1] ?? null;

    return {
      conversationId: item.bundle.conversationId,
      brandId: item.bundle.brandId,
      customerId: item.bundle.customerId,
      shipmentId: item.bundle.shipmentId,
      ndrEventId: item.bundle.ndrEventId,
      tenantKeyId: item.bundle.tenantKeyId,
      brandName: item.brandName,
      awb: item.bundle.awb,
      shipmentStatus: item.bundle.shipmentStatus,
      paymentMode: item.bundle.paymentMode,
      itemsSummary: item.itemsSummary,
      ndrReasonCode: item.bundle.ndrReasonCode,
      conversationStatus: item.bundle.conversationStatus,
      workflowState: item.bundle.workflowState,
      detectedLanguage: item.bundle.detectedLanguage,
      isAiPaused: item.bundle.isAiPaused,
      isOptedOut: Boolean(activeOptOut),
      activeTakeoverStatus:
        latestTakeover && activeSet.has(latestTakeover) ? latestTakeover : null,
      latestTakeoverStatus: latestTakeover,
      state: {
        requestedDateIso: item.bundle.state.requestedDateIst
          ? item.bundle.state.requestedDateIst.toISOString().slice(0, 10)
          : null,
        requestedSlot: item.bundle.state.requestedSlot,
        correctedAddressLine1: item.bundle.state.correctedAddressLine1,
        correctedLandmark: item.bundle.state.correctedLandmark,
        correctedCity: item.bundle.state.correctedCity,
        correctedPincode: item.bundle.state.correctedPincode,
        paymentPreference: item.bundle.state.paymentPreference,
        isConfirmedByCustomer: item.bundle.state.isConfirmedByCustomer,
      },
      latestOperation: latestOp
        ? { type: latestOp.operationType, status: latestOp.status }
        : null,
      messages: item.messages.map((m) => ({
        id: m.id,
        sequenceNo: m.sequenceNo,
        sender: m.sender,
        text: m.text,
        language: m.language,
        createdAt: m.createdAt,
      })),
    };
  }
}

function createDryRunDemoTmsClient(
  failureSimulations: Map<string, DemoFailureMode>
): TmsClient {
  const checkFailure = (awb: string, op: "reattempt" | "address" | "other") => {
    const mode = failureSimulations.get(awb) ?? "NONE";
    if (mode === "TMS_TIMEOUT") {
      throw new TmsTimeoutError("Simulated TMS timeout (demo failure mode).", {
        correlationId: `sim_${randomUUID().slice(0, 6)}`,
        outcomeUnknown: true,
      });
    }
    if (mode === "TMS_FAILURE") {
      throw new TmsServerError("Simulated TMS 502 Bad Gateway (demo failure mode).", {
        statusCode: 502,
      });
    }
    if (mode === "INVALID_SLOT" && op === "reattempt") {
      throw new TmsValidationError("Simulated TMS invalid slot rejection (demo failure mode).", {
        statusCode: 422,
      });
    }
    if (mode === "ADDRESS_REJECTED" && op === "address") {
      throw new TmsValidationError("Simulated TMS address rejection (demo failure mode).", {
        statusCode: 422,
      });
    }
  };

  const checkPincodeFn = async (_creds: TmsTenantCredentials, pincode: string) => ({
    pincode,
    serviceable: !pincode.startsWith("999"),
    city: "Bengaluru",
    state: "Karnataka",
    cod_available: true,
  });

  return {
    checkPincode: checkPincodeFn,
    checkPincodeServiceability: checkPincodeFn,
    scheduleReattempt: async (
      _creds: TmsTenantCredentials,
      awb: string,
      payload: { date: string; slot: string }
    ) => {
      checkFailure(awb, "reattempt");
      return {
        statusCode: 200,
        correlationId: `demo_${randomUUID().slice(0, 6)}`,
        data: {
          awb,
          status: "reattempt_scheduled",
          scheduled_date: payload.date,
          slot: payload.slot,
        },
      };
    },
    updateAddress: async (_creds: TmsTenantCredentials, awb: string) => {
      checkFailure(awb, "address");
      return {
        statusCode: 200,
        correlationId: `demo_${randomUUID().slice(0, 6)}`,
        data: { awb, status: "address_updated" },
      };
    },
    switchPaymentMode: async (_creds: TmsTenantCredentials, awb: string) => {
      checkFailure(awb, "other");
      return {
        statusCode: 200,
        correlationId: `demo_${randomUUID().slice(0, 6)}`,
        data: { awb, payment_mode: "PREPAID", status: "payment_mode_updated" },
      };
    },
    confirmRto: async (_creds: TmsTenantCredentials, awb: string) => {
      checkFailure(awb, "other");
      return {
        statusCode: 200,
        correlationId: `demo_${randomUUID().slice(0, 6)}`,
        data: { awb, status: "rto_confirmed" },
      };
    },
    optOut: async (_creds: TmsTenantCredentials, awb: string) => ({
      statusCode: 200,
      correlationId: `demo_${randomUUID().slice(0, 6)}`,
      data: { awb, opted_out: true },
    }),
    getShipment: async (_creds: TmsTenantCredentials, awb: string) => ({
      awb,
      status: "ndr_open",
      payment_mode: "COD",
    }),
    fetchNdrs: async () => ({ items: [], next_page: null, total: 0 }),
  } as unknown as TmsClient;
}

function isPrismaUniqueConstraintError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === "P2002";
  }
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export interface UpsertDemoCustomerInput {
  brandId: string;
  phoneHash: string;
  phoneLast4?: string;
  displayName?: string;
  externalCustomerRef?: string;
  maxAttempts?: number;
}

/**
 * Collision-safe customer upsert for demo sessions.
 * - Preserves `(brand_id, phone_hash)` uniqueness constraint.
 * - Handles concurrent Prisma P2002 races by looking up and reusing the existing customer,
 *   with bounded retries only for recoverable unique-constraint conflicts.
 */
export async function upsertDemoCustomerSafely(
  db: Pick<PrismaClient, "customer">,
  input: UpsertDemoCustomerInput
) {
  const maxAttempts = Math.max(1, Math.min(input.maxAttempts ?? 3, 5));
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await db.customer.upsert({
        where: { brandId_phoneHash: { brandId: input.brandId, phoneHash: input.phoneHash } },
        create: {
          brandId: input.brandId,
          phoneHash: input.phoneHash,
          phoneLast4: input.phoneLast4 ?? "9999",
          displayName: input.displayName ?? "Demo Customer",
          externalCustomerRef: input.externalCustomerRef,
        },
        update: {},
      });
    } catch (err) {
      if (!isPrismaUniqueConstraintError(err)) {
        throw err;
      }
      lastError = err;
      const existing = await db.customer.findUnique({
        where: { brandId_phoneHash: { brandId: input.brandId, phoneHash: input.phoneHash } },
      });
      if (existing) {
        return existing;
      }
    }
  }

  throw lastError;
}

async function upsertBrandSafely(prisma: PrismaClient, code: string, name: string) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await prisma.brand.upsert({
        where: { code },
        create: { code, name, isActive: true },
        update: { isActive: true },
      });
    } catch (err) {
      if (!isPrismaUniqueConstraintError(err) || attempt === 3) {
        throw err;
      }
      const existing = await prisma.brand.findUnique({ where: { code } });
      if (existing) return existing;
    }
  }
  throw new Error(`Failed to upsert demo brand ${code}`);
}

async function upsertBrandConfigSafely(prisma: PrismaClient, brandId: string) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await prisma.brandConfig.upsert({
        where: { brandId_version: { brandId, version: 1 } },
        create: {
          brandId,
          version: 1,
          communicationTone: "friendly",
          supportedLanguages: [
            LanguageCode.EN,
            LanguageCode.HI,
            LanguageCode.HINGLISH,
            LanguageCode.TA,
          ],
          allowedActions: [
            ShipmentOperationType.SCHEDULE_REATTEMPT,
            ShipmentOperationType.UPDATE_ADDRESS,
            ShipmentOperationType.SWITCH_PAYMENT_MODE,
            ShipmentOperationType.CONFIRM_RTO,
            ShipmentOperationType.OPT_OUT,
          ],
          maxReminders: 1,
          isActive: true,
        },
        update: { isActive: true },
      });
    } catch (err) {
      if (!isPrismaUniqueConstraintError(err) || attempt === 3) {
        throw err;
      }
      const existing = await prisma.brandConfig.findUnique({
        where: { brandId_version: { brandId, version: 1 } },
      });
      if (existing) return existing;
    }
  }
  throw new Error(`Failed to upsert demo brand config for ${brandId}`);
}

export class DemoChatSessionService {
  private readonly store = new InMemoryDemoStore();
  private readonly prisma?: PrismaClient;
  private readonly shadowSink = new InMemoryDecisionLogSink();
  private readonly failureSimulations = new Map<string, DemoFailureMode>();
  private readonly providerLabel: string;
  private readonly aiMode: "LIVE_GEMINI" | "DETERMINISTIC_DEMO";
  public readonly chatService: CustomerChatService;
  private readonly workflowEngine: NdrRescueWorkflowEngine;
  private readonly sessionMode: "demo" | "sandbox";

  constructor(
    private readonly chatTokenSecret: string,
    options: {
      geminiApiKey?: string;
      geminiModel?: string;
      mlClient?: MlClient;
      prisma?: PrismaClient;
      mode?: "demo" | "sandbox";
    } = {}
  ) {
    this.prisma = options.prisma;
    this.sessionMode = options.mode ?? "demo";
    const llmProvider: LlmProvider = options.geminiApiKey
      ? new GeminiLlmProvider({
          apiKey: options.geminiApiKey,
          modelName: options.geminiModel ?? "gemini-2.5-flash",
          timeoutMs: 15_000,
        })
      : new DemoDeterministicLlmProvider();
    this.providerLabel = llmProvider.providerName;
    this.aiMode = options.geminiApiKey ? "LIVE_GEMINI" : "DETERMINISTIC_DEMO";

    const orchestrator = new AgentOrchestrator(llmProvider, { mlClient: options.mlClient });
    const optOutService = new OptOutService(
      this.prisma ? new PrismaOptOutRepository(this.prisma) : this.store
    );
    const policyService = new PolicyService();
    const takeoverService = new HumanTakeoverService(
      this.prisma ? new PrismaHumanTakeoverRepository(this.prisma) : this.store
    );
    const shadowService = new DecisionShadowService(this.shadowSink);
    const tmsClient = createDryRunDemoTmsClient(this.failureSimulations);
    const idempotencyService = new TmsIdempotencyService(
      this.prisma ? new PrismaTmsOperationStore(this.prisma) : this.store
    );
    const reconciliationService = new TmsReconciliationService(
      tmsClient,
      this.prisma ? new PrismaTmsOperationStore(this.prisma) : this.store
    );
    const workflowRepo: WorkflowRepository = this.prisma
      ? new PrismaWorkflowRepository(this.prisma)
      : this.store;
    const chatReadRepo: ChatReadRepository = this.prisma
      ? new PrismaChatReadRepository(this.prisma)
      : this.store;

    this.workflowEngine = new NdrRescueWorkflowEngine(
      workflowRepo,
      orchestrator,
      tmsClient,
      idempotencyService,
      reconciliationService,
      {
        policyService,
        optOutService,
        takeoverService,
        shadowService,
      }
    );

    this.chatService = new CustomerChatService(
      chatReadRepo,
      this.workflowEngine,
      takeoverService,
      (): TmsTenantCredentials => ({
        tenantKeyId: "demo-sandbox-tenant",
        apiKey: "demo-dry-run-key-never-exposed",
      })
    );
  }

  private async seedPrismaDemoScenario(
    prisma: PrismaClient,
    scenario: DemoScenarioId
  ): Promise<{ brandId: string; customerId: string; shipmentId: string; ndrEventId: string }> {
    const brand = await upsertBrandSafely(prisma, "DEMO_APPAREL", "Demo Apparel");

    await upsertBrandConfigSafely(prisma, brand.id);

    return prisma.$transaction(async (tx) => {
      const uniqueTag = randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
      const phoneSeed = `demo-session:${brand.id}:${randomUUID()}`;
      const phoneHash = computePhoneHash(phoneSeed, DEMO_PHONE_SECRET);

      const customer = await upsertDemoCustomerSafely(tx, {
        brandId: brand.id,
        phoneHash,
        phoneLast4: "9999",
        displayName: "Demo Customer",
        externalCustomerRef: `demo_${uniqueTag}`,
      });

      const awb = `RP-DEMO-${uniqueTag}`;
      const paymentMode =
        scenario === "ADDRESS_ISSUE" || scenario === "FUTURE_DELIVERY_REQUESTED"
          ? PaymentMode.PREPAID
          : PaymentMode.COD;

      const shipment = await tx.shipment.create({
        data: {
          tenantKeyId: "demo-sandbox-tenant",
          brandId: brand.id,
          customerId: customer.id,
          awb,
          paymentMode,
          codAmount: paymentMode === PaymentMode.COD ? 999 : null,
          status: ShipmentStatus.NDR_OPEN,
          addressLine1: "14 MG Road, Indiranagar",
          city: "Bengaluru",
          pincode: "560001",
          itemsSummary: [{ name: "Demo Apparel Cotton Kurta Set", quantity: 1 }],
        },
      });

      const reasonCode =
        scenario === "OTHER" ? NdrReasonCode.CUSTOMER_NOT_REACHABLE : (scenario as NdrReasonCode);
      const ndr = await tx.ndrEvent.create({
        data: {
          tenantKeyId: "demo-sandbox-tenant",
          brandId: brand.id,
          shipmentId: shipment.id,
          externalNdrId: `demo_ndr_${uniqueTag}`,
          reasonCode,
          attemptNo: 1,
          attemptedAt: new Date(),
          sourceMetadata: { isSynthetic: true, sourceLabel: "SYNTHETIC_DEMO_EVENT" },
        },
      });

      await tx.shipmentTimeline.create({
        data: {
          brandId: brand.id,
          shipmentId: shipment.id,
          ndrEventId: ndr.id,
          eventType: "NDR_DETECTED",
          description: `Synthetic demo NDR created (${reasonCode}).`,
          actorType: TimelineActorType.SYSTEM,
        },
      });

      return {
        brandId: brand.id,
        customerId: customer.id,
        shipmentId: shipment.id,
        ndrEventId: ndr.id,
      };
    });
  }

  async createDemoSession(params: {
    scenario: DemoScenarioId;
    language?: LanguageCode;
  }): Promise<{ accessToken: string; view: CustomerChatView }> {
    const seeded = this.prisma
      ? await this.seedPrismaDemoScenario(this.prisma, params.scenario)
      : this.store.seedDemoScenario(params.scenario, params.language);
    const turn = await this.workflowEngine.startConversation({
      brandId: seeded.brandId,
      shipmentId: seeded.shipmentId,
      ndrEventId: seeded.ndrEventId,
      channel: ConversationChannel.WEB_CHAT,
      preferredLanguage: params.language ?? LanguageCode.EN,
    });

    const accessToken = issueChatAccessToken(
      {
        conversationId: turn.conversationId,
        brandId: seeded.brandId,
        customerId: seeded.customerId,
        mode: this.sessionMode,
      },
      this.chatTokenSecret
    );

    const view = await this.chatService.getConversationView({
      conversationId: turn.conversationId,
      brandId: seeded.brandId,
      customerId: seeded.customerId,
      mode: this.sessionMode,
    });

    return { accessToken, view };
  }

  async getDemoJourneyView(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
  }): Promise<DemoJourneyView | null> {
    if (this.prisma) {
      const conv = await this.prisma.conversation.findFirst({
        where: {
          id: params.conversationId,
          brandId: params.brandId,
          shipment: { customerId: params.customerId, tenantKeyId: "demo-sandbox-tenant" },
        },
        include: {
          shipment: true,
          ndrEvent: true,
          state: true,
          operations: { orderBy: { createdAt: "desc" }, take: 1 },
          timelineEvents: { orderBy: { occurredAt: "asc" } },
        },
      });
      if (!conv) return null;
      const chatView = await this.chatService.getConversationView({ ...params, mode: "demo" });
      const latestOp = conv.operations[0] ?? null;
      const latestDecision = await this.shadowSink.findLatestDecisionForConversation(
        params.conversationId,
        params.brandId
      );
      return {
        conversationId: params.conversationId,
        isSynthetic: true,
        sourceLabel: "SYNTHETIC_DEMO_EVENT",
        failureSimulation: this.failureSimulations.get(conv.shipment.awb) ?? "NONE",
        shipment: {
          id: conv.shipment.id,
          awb: conv.shipment.awb,
          brandName: chatView.shipment.brandName,
          paymentMode: conv.shipment.paymentMode,
          codAmount: conv.shipment.codAmount ? conv.shipment.codAmount.toString() : null,
          status: conv.shipment.status,
          city: conv.shipment.city,
          pincode: conv.shipment.pincode,
        },
        ndr: {
          id: conv.ndrEvent.id,
          reasonCode: conv.ndrEvent.reasonCode,
          attemptNo: conv.ndrEvent.attemptNo,
          attemptedAt: conv.ndrEvent.attemptedAt.toISOString(),
          processingStatus: conv.ndrEvent.processingStatus,
        },
        workflow: {
          workflowState: conv.currentState as DemoJourneyView["workflow"]["workflowState"],
          conversationStatus: conv.status,
          optedOut: chatView.optedOut,
          humanTakeoverActive: chatView.humanTakeover.active,
          isConfirmedByCustomer: conv.state?.isConfirmedByCustomer ?? false,
          requestedDateIso: conv.state?.requestedDateIst
            ? conv.state.requestedDateIst.toISOString().slice(0, 10)
            : null,
          requestedSlot: conv.state?.requestedSlot ?? null,
          correctedAddressLine1: conv.state?.correctedAddressLine1 ?? null,
          correctedCity: conv.state?.correctedCity ?? null,
          correctedPincode: conv.state?.correctedPincode ?? null,
          paymentPreference: conv.state?.paymentPreference ?? null,
        },
        aiActivity: {
          provider: this.providerLabel,
          mode: this.aiMode,
          tmsAdapterMode: "DRY_RUN_DEMO_TMS",
          detectedLanguage: chatView.language,
          currentIntent: conv.currentIntent ?? latestDecision?.contextSnapshot.customer_intent ?? null,
          shadowRecommendedAction: latestDecision?.shadowRecommendedAction ?? null,
          authoritativeAction: latestDecision?.authoritativeAction ?? null,
          readinessStatus: latestDecision?.shadowReadinessStatus ?? "NOT_READY",
          executedAction: latestDecision?.executedAction ?? null,
          executionStatus: latestDecision?.executionStatus ?? null,
        },
        tmsExecution: latestOp
          ? {
              operationType: latestOp.operationType,
              status: latestOp.status,
              idempotencyKey: latestOp.idempotencyKey,
              lastErrorCode: latestOp.lastErrorCode ?? null,
              lastErrorMessage: latestOp.lastErrorMessage ?? null,
              completedAt: latestOp.completedAt?.toISOString() ?? null,
            }
          : null,
        timeline: conv.timelineEvents.map((t) => ({
          eventType: t.eventType,
          description: t.description,
          actorType: t.actorType,
          occurredAt: t.occurredAt.toISOString(),
        })),
        chatView,
      };
    }

    const record = await this.store.loadCustomerChatRecord(params);
    if (!record) return null;
    const chatView = await this.chatService.getConversationView({
      ...params,
      mode: "demo",
    });
    const bundle = await this.store.loadConversationBundle(params.conversationId);
    const convRaw = (this.store as unknown as {
      conversations: Map<
        string,
        {
          operations: TmsOperationRecord[];
          timeline: Array<{
            eventType: string;
            description: string;
            actorType: string;
            occurredAt: string;
          }>;
        }
      >;
    }).conversations.get(params.conversationId);
    const ops = convRaw?.operations ?? [];
    const latestOp = ops[ops.length - 1] ?? null;
    const latestDecision = await this.shadowSink.findLatestDecisionForConversation(
      params.conversationId,
      params.brandId
    );
    const timeline = convRaw?.timeline ?? [];

    return {
      conversationId: params.conversationId,
      isSynthetic: true,
      sourceLabel: "SYNTHETIC_DEMO_EVENT",
      failureSimulation: this.failureSimulations.get(record.awb) ?? "NONE",
      shipment: {
        id: record.shipmentId,
        awb: record.awb,
        brandName: record.brandName,
        paymentMode: record.paymentMode,
        codAmount: record.paymentMode === PaymentMode.COD ? "999.00" : null,
        status: record.shipmentStatus,
        city: bundle?.shipmentCity ?? "Bengaluru",
        pincode: "560001",
      },
      ndr: {
        id: record.ndrEventId,
        reasonCode: record.ndrReasonCode,
        attemptNo: 1,
        attemptedAt: chatView.messages[0]?.createdAt ?? new Date().toISOString(),
        processingStatus: record.workflowState,
      },
      workflow: {
        workflowState: record.workflowState,
        conversationStatus: record.conversationStatus,
        optedOut: record.isOptedOut,
        humanTakeoverActive: Boolean(record.activeTakeoverStatus),
        isConfirmedByCustomer: record.state.isConfirmedByCustomer,
        requestedDateIso: record.state.requestedDateIso,
        requestedSlot: record.state.requestedSlot,
        correctedAddressLine1: record.state.correctedAddressLine1,
        correctedCity: record.state.correctedCity,
        correctedPincode: record.state.correctedPincode,
        paymentPreference: record.state.paymentPreference,
      },
      aiActivity: {
        provider: this.providerLabel,
        mode: this.aiMode,
        tmsAdapterMode: "DRY_RUN_DEMO_TMS",
        detectedLanguage: chatView.language,
        currentIntent: latestDecision?.contextSnapshot.customer_intent ?? null,
        shadowRecommendedAction: latestDecision?.shadowRecommendedAction ?? null,
        authoritativeAction: latestDecision?.authoritativeAction ?? null,
        readinessStatus: latestDecision?.shadowReadinessStatus ?? "NOT_READY",
        executedAction: latestDecision?.executedAction ?? null,
        executionStatus: latestDecision?.executionStatus ?? null,
      },
      tmsExecution: latestOp
        ? {
            operationType: latestOp.operationType,
            status: latestOp.status,
            idempotencyKey: latestOp.idempotencyKey,
            lastErrorCode: latestOp.lastErrorCode ?? null,
            lastErrorMessage: latestOp.lastErrorMessage ?? null,
            completedAt: latestOp.completedAt?.toISOString() ?? null,
          }
        : null,
      timeline,
      chatView,
    };
  }

  async setFailureSimulation(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
    mode: DemoFailureMode;
  }): Promise<DemoFailureMode | null> {
    if (this.prisma) {
      const conv = await this.prisma.conversation.findFirst({
        where: {
          id: params.conversationId,
          brandId: params.brandId,
          shipment: { customerId: params.customerId, tenantKeyId: "demo-sandbox-tenant" },
        },
        include: { shipment: { select: { awb: true } } },
      });
      if (!conv) return null;
      this.failureSimulations.set(conv.shipment.awb, params.mode);
      return params.mode;
    }
    const record = await this.store.loadCustomerChatRecord(params);
    if (!record) return null;
    this.failureSimulations.set(record.awb, params.mode);
    return params.mode;
  }

  async resetDemoSession(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
  }): Promise<{ reset: boolean; conflict?: boolean }> {
    if (this.prisma) {
      const conv = await this.prisma.conversation.findFirst({
        where: {
          id: params.conversationId,
          brandId: params.brandId,
          shipment: { customerId: params.customerId, tenantKeyId: "demo-sandbox-tenant" },
        },
        include: {
          shipment: { select: { id: true, awb: true, tenantKeyId: true } },
          operations: { select: { status: true } },
        },
      });
      if (!conv || conv.shipment.tenantKeyId !== "demo-sandbox-tenant") {
        return { reset: false };
      }
      if (conv.operations.some((o) => o.status === OperationStatus.IN_PROGRESS)) {
        return { reset: false, conflict: true };
      }
      this.failureSimulations.delete(conv.shipment.awb);
      await this.prisma.$transaction(async (tx) => {
        await tx.shipmentTimeline.deleteMany({ where: { shipmentId: conv.shipment.id } });
        await tx.shipmentOperation.deleteMany({ where: { shipmentId: conv.shipment.id } });
        await tx.humanTakeover.deleteMany({ where: { conversationId: conv.id } });
        await tx.reminderJob.deleteMany({ where: { conversationId: conv.id } });
        await tx.message.deleteMany({ where: { conversationId: conv.id } });
        await tx.conversationState.deleteMany({ where: { conversationId: conv.id } });
        await tx.conversation.delete({ where: { id: conv.id } });
        await tx.ndrEvent.delete({ where: { id: conv.ndrEventId } });
        await tx.shipment.delete({ where: { id: conv.shipment.id } });
      });
      return { reset: true };
    }

    const record = await this.store.loadCustomerChatRecord(params);
    if (!record) return { reset: false };
    const convMap = (this.store as unknown as {
      conversations: Map<string, { operations: TmsOperationRecord[] }>;
    }).conversations;
    const ops = convMap.get(params.conversationId)?.operations ?? [];
    if (ops.some((o) => o.status === OperationStatus.IN_PROGRESS)) {
      return { reset: false, conflict: true };
    }
    this.failureSimulations.delete(record.awb);
    convMap.delete(params.conversationId);
    return { reset: true };
  }
}
