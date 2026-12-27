import {
  ConversationStatus,
  DeliverySlot,
  HumanTakeoverStatus,
  LanguageCode,
  MessageSenderType,
  NdrReasonCode,
  OperationStatus,
  OptOutStatus,
  PrismaClient,
  ShipmentStatus,
} from "@prisma/client";
import { AppError } from "../../shared/appError";
import type { TmsTenantCredentials } from "../tms";
import type { HumanTakeoverService } from "../takeover";
import { getIstDateString, type NdrRescueWorkflowEngine, type WorkflowState } from "../workflow";
import type {
  ChatPersistedRecord,
  ChatReadRepository,
  CustomerActionStage,
  CustomerAvailableDateOption,
  CustomerChatView,
  CustomerHumanTakeoverView,
  CustomerMessageSender,
  CustomerOperationOutcomeView,
  CustomerStructuredPrompt,
} from "./chat.types";

const REASON_LABELS: Record<NdrReasonCode, string> = {
  CUSTOMER_NOT_REACHABLE: "Customer was unreachable during delivery attempt",
  ADDRESS_ISSUE: "Delivery address or landmark needs confirmation",
  FUTURE_DELIVERY_REQUESTED: "Customer requested delivery on a later date",
  COD_NOT_READY: "Cash on Delivery amount was not ready",
  CUSTOMER_REFUSED: "Delivery was declined at the doorstep",
  OTHER: "Delivery attempt could not be completed",
};

const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  ACTIVE: "Out for resolution",
  NDR_OPEN: "Delivery attempt unsuccessful",
  REATTEMPT_SCHEDULED: "Reattempt scheduled",
  ADDRESS_UPDATED: "Address updated",
  PREPAID_SWITCHED: "Switched to Prepaid",
  DELIVERED: "Delivered",
  RTO_INITIATED: "Return to origin initiated",
  RTO_CONFIRMED: "Return to origin confirmed",
  HANDED_OVER: "Assigned to support specialist",
  OPTED_OUT: "Updates paused",
};

function mapSender(senderType: MessageSenderType): CustomerMessageSender {
  switch (senderType) {
    case MessageSenderType.CUSTOMER:
      return "CUSTOMER";
    case MessageSenderType.AI_AGENT:
      return "ASSISTANT";
    case MessageSenderType.HUMAN_OPERATOR:
      return "HUMAN_AGENT";
    case MessageSenderType.SYSTEM:
    default:
      return "SYSTEM";
  }
}

function buildIstAvailableDates(now: Date): CustomerAvailableDateOption[] {
  const todayIso = getIstDateString(now);
  const [y, m, d] = todayIso.split("-").map(Number);
  const baseUtc = Date.UTC(y!, m! - 1, d!);
  const dates: CustomerAvailableDateOption[] = [];

  for (let offset = 0; offset <= 3; offset++) {
    const dt = new Date(baseUtc + offset * 86_400_000);
    if (dt.getUTCDay() === 0) {
      // Sundays are not eligible per backend reattempt rules
      continue;
    }
    const isoDate = dt.toISOString().slice(0, 10);
    const label =
      offset === 0
        ? `Today (${isoDate})`
        : offset === 1
          ? `Tomorrow (${isoDate})`
          : new Intl.DateTimeFormat("en-IN", {
              weekday: "short",
              month: "short",
              day: "numeric",
              timeZone: "UTC",
            }).format(dt) + ` (${isoDate})`;
    dates.push({ isoDate, label });
  }

  return dates;
}

function mapTakeoverView(record: ChatPersistedRecord): CustomerHumanTakeoverView {
  if (
    record.activeTakeoverStatus === HumanTakeoverStatus.ASSIGNED ||
    record.activeTakeoverStatus === HumanTakeoverStatus.IN_PROGRESS ||
    record.activeTakeoverStatus === HumanTakeoverStatus.ACTIVE
  ) {
    return { active: true, status: "IN_PROGRESS" };
  }
  if (record.activeTakeoverStatus === HumanTakeoverStatus.REQUESTED) {
    return { active: true, status: "REQUESTED" };
  }
  if (
    record.latestTakeoverStatus === HumanTakeoverStatus.RESOLVED ||
    record.latestTakeoverStatus === HumanTakeoverStatus.CLOSED
  ) {
    return { active: false, status: "RESOLVED" };
  }
  return { active: false, status: "NONE" };
}

function mapActionStage(record: ChatPersistedRecord): CustomerActionStage {
  if (record.isOptedOut || record.conversationStatus === ConversationStatus.OPTED_OUT) {
    return "CUSTOMER_OPTED_OUT";
  }
  if (
    record.activeTakeoverStatus !== null ||
    record.conversationStatus === ConversationStatus.HUMAN_TAKEOVER ||
    record.isAiPaused
  ) {
    return "HUMAN_TAKEOVER_REQUESTED";
  }
  if (
    record.conversationStatus === ConversationStatus.CLOSED ||
    record.conversationStatus === ConversationStatus.RESOLVED ||
    record.workflowState === "COMPLETED" ||
    record.workflowState === "CANCELLED"
  ) {
    return "CONVERSATION_CLOSED";
  }
  if (record.workflowState === "TMS_SUCCEEDED") {
    return "ACTION_SUCCEEDED";
  }
  if (record.workflowState === "TMS_FAILED") {
    return "ACTION_FAILED";
  }
  if (record.workflowState === "TMS_PENDING" || record.workflowState === "TMS_UNKNOWN") {
    return "ACTION_PENDING_VERIFICATION";
  }
  if (
    record.workflowState === "AWAITING_CONFIRMATION" ||
    record.conversationStatus === ConversationStatus.AWAITING_CONFIRMATION
  ) {
    return "AWAITING_CONFIRMATION";
  }
  return "AGENT_RESPONSE_COMPLETED";
}

function buildStructuredPrompt(
  record: ChatPersistedRecord,
  actionStage: CustomerActionStage,
  now: Date
): CustomerStructuredPrompt {
  if (
    actionStage === "CUSTOMER_OPTED_OUT" ||
    actionStage === "CONVERSATION_CLOSED" ||
    actionStage === "HUMAN_TAKEOVER_REQUESTED" ||
    actionStage === "ACTION_SUCCEEDED" ||
    actionStage === "ACTION_PENDING_VERIFICATION"
  ) {
    return { kind: "NONE", awaitingConfirmation: false };
  }

  const awaitingConfirmation = actionStage === "AWAITING_CONFIRMATION";

  switch (record.ndrReasonCode) {
    case NdrReasonCode.CUSTOMER_NOT_REACHABLE:
    case NdrReasonCode.FUTURE_DELIVERY_REQUESTED:
      return {
        kind: "REATTEMPT_SLOTS",
        awaitingConfirmation,
        selectedDateIso: record.state.requestedDateIso,
        selectedSlot: record.state.requestedSlot,
        availableDates: buildIstAvailableDates(now),
        availableSlots: [DeliverySlot.MORNING, DeliverySlot.AFTERNOON, DeliverySlot.EVENING],
      };
    case NdrReasonCode.ADDRESS_ISSUE:
      return {
        kind: "ADDRESS_FORM",
        awaitingConfirmation,
        line1: record.state.correctedAddressLine1,
        landmark: record.state.correctedLandmark,
        city: record.state.correctedCity,
        pincode: record.state.correctedPincode,
      };
    case NdrReasonCode.COD_NOT_READY:
      return {
        kind: "PREPAID_CONFIRM",
        awaitingConfirmation,
        currentPaymentMode: record.paymentMode,
      };
    case NdrReasonCode.CUSTOMER_REFUSED:
      return {
        kind: "RTO_CONFIRM",
        awaitingConfirmation,
      };
    case NdrReasonCode.OTHER:
    default:
      return { kind: "NONE", awaitingConfirmation: false };
  }
}

function mapOperationOutcome(
  record: ChatPersistedRecord
): CustomerOperationOutcomeView | null {
  if (!record.latestOperation) {
    return null;
  }
  const { type, status } = record.latestOperation;
  if (status === OperationStatus.SUCCEEDED) {
    const isDemo = record.tenantKeyId === "demo-sandbox-tenant";
    return {
      type,
      status: "SUCCEEDED",
      customerMessage: isDemo
        ? "Your delivery preference was recorded in this demonstration. No live carrier update was made."
        : "Your delivery request was accepted by the TMS. Carrier execution and physical delivery are pending confirmation.",
    };
  }
  if (status === OperationStatus.FAILED) {
    return {
      type,
      status: "FAILED",
      customerMessage: "We could not complete that update right now. You can retry or request support.",
    };
  }
  if (status === OperationStatus.UNKNOWN) {
    return {
      type,
      status: "UNKNOWN",
      customerMessage:
        "Your request is still being verified with the courier partner. Please avoid submitting it again.",
    };
  }
  return {
    type,
    status: "PENDING",
    customerMessage: "Verification with the courier partner is in progress.",
  };
}

export class PrismaChatReadRepository implements ChatReadRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async loadCustomerChatRecord(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
  }): Promise<ChatPersistedRecord | null> {
    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: params.conversationId,
        brandId: params.brandId,
        shipment: {
          customerId: params.customerId,
        },
      },
      include: {
        brand: { select: { name: true } },
        shipment: {
          select: {
            id: true,
            tenantKeyId: true,
            customerId: true,
            awb: true,
            status: true,
            paymentMode: true,
            itemsSummary: true,
            customer: { select: { phoneHash: true } },
          },
        },
        ndrEvent: { select: { id: true, reasonCode: true } },
        state: true,
        messages: {
          orderBy: { sequenceNo: "asc" },
          select: {
            id: true,
            sequenceNo: true,
            senderType: true,
            content: true,
            language: true,
            createdAt: true,
          },
        },
        humanTakeovers: {
          orderBy: { startedAt: "desc" },
          take: 1,
          select: { status: true },
        },
        operations: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { operationType: true, status: true },
        },
      },
    });

    if (!conv) {
      return null;
    }

    const activeOptOut = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId: conv.brandId,
          phoneHash: conv.shipment.customer.phoneHash,
        },
      },
      select: { status: true },
    });

    const latestTakeover = conv.humanTakeovers[0]?.status ?? null;
    const activeTakeoverStatuses = new Set<HumanTakeoverStatus>([
      HumanTakeoverStatus.REQUESTED,
      HumanTakeoverStatus.ASSIGNED,
      HumanTakeoverStatus.IN_PROGRESS,
      HumanTakeoverStatus.ACTIVE,
    ]);

    const itemsSummary = Array.isArray(conv.shipment.itemsSummary)
      ? (conv.shipment.itemsSummary as Array<{ name: string; quantity: number }>)
      : null;

    return {
      conversationId: conv.id,
      brandId: conv.brandId,
      customerId: conv.shipment.customerId,
      shipmentId: conv.shipment.id,
      ndrEventId: conv.ndrEvent.id,
      tenantKeyId: conv.shipment.tenantKeyId,
      brandName: conv.brand.name,
      awb: conv.shipment.awb,
      shipmentStatus: conv.shipment.status,
      paymentMode: conv.shipment.paymentMode,
      itemsSummary,
      ndrReasonCode: conv.ndrEvent.reasonCode,
      conversationStatus: conv.status,
      workflowState: (conv.currentState as WorkflowState) || "NDR_RECEIVED",
      detectedLanguage: conv.detectedLanguage,
      isAiPaused: conv.isAiPaused,
      isOptedOut: activeOptOut?.status === OptOutStatus.ACTIVE,
      activeTakeoverStatus:
        latestTakeover && activeTakeoverStatuses.has(latestTakeover) ? latestTakeover : null,
      latestTakeoverStatus: latestTakeover,
      state: {
        requestedDateIso: conv.state?.requestedDateIst
          ? conv.state.requestedDateIst.toISOString().slice(0, 10)
          : null,
        requestedSlot: conv.state?.requestedSlot ?? null,
        correctedAddressLine1: conv.state?.correctedAddressLine1 ?? null,
        correctedLandmark: conv.state?.correctedLandmark ?? null,
        correctedCity: conv.state?.correctedCity ?? null,
        correctedPincode: conv.state?.correctedPincode ?? null,
        paymentPreference: conv.state?.paymentPreference ?? null,
        isConfirmedByCustomer: conv.state?.isConfirmedByCustomer ?? false,
      },
      latestOperation: conv.operations[0]
        ? {
            type: conv.operations[0].operationType,
            status: conv.operations[0].status,
          }
        : null,
      messages: conv.messages.map((m) => ({
        id: m.id,
        sequenceNo: m.sequenceNo,
        sender: mapSender(m.senderType),
        text: m.content,
        language: m.language ?? LanguageCode.EN,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }
}

export class CustomerChatService {
  constructor(
    private readonly readRepo: ChatReadRepository,
    private readonly workflowEngine: NdrRescueWorkflowEngine,
    private readonly takeoverService: HumanTakeoverService,
    private readonly resolveTmsCredentials: (
      tenantKeyId: string,
      isDemo: boolean
    ) => TmsTenantCredentials
  ) {}

  private toCustomerView(
    record: ChatPersistedRecord,
    isDemo: boolean,
    now: Date
  ): CustomerChatView {
    const actionStage = mapActionStage(record);
    const optedOut = actionStage === "CUSTOMER_OPTED_OUT";
    const closed = actionStage === "CONVERSATION_CLOSED";
    const humanTakeover = mapTakeoverView(record);

    return {
      conversationId: record.conversationId,
      isDemo,
      language: record.detectedLanguage ?? LanguageCode.EN,
      actionStage,
      canReply: !optedOut && !closed && !humanTakeover.active && !record.isAiPaused,
      optedOut,
      closed,
      humanTakeover,
      shipment: {
        awb: record.awb,
        brandName: record.brandName,
        deliveryStatusLabel: SHIPMENT_STATUS_LABELS[record.shipmentStatus],
        failedReasonLabel: REASON_LABELS[record.ndrReasonCode],
        paymentMode: record.paymentMode,
        itemsSummary: record.itemsSummary,
      },
      messages: record.messages,
      structuredPrompt: buildStructuredPrompt(record, actionStage, now),
      lastOperationOutcome: mapOperationOutcome(record),
    };
  }

  async getConversationView(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
    mode: "customer" | "demo" | "sandbox";
    now?: Date;
  }): Promise<CustomerChatView> {
    const record = await this.readRepo.loadCustomerChatRecord({
      conversationId: params.conversationId,
      brandId: params.brandId,
      customerId: params.customerId,
    });
    if (!record) {
      throw new AppError("Conversation not found or access denied.", 404, "CONVERSATION_NOT_FOUND");
    }
    return this.toCustomerView(record, params.mode !== "customer", params.now ?? new Date());
  }

  async sendCustomerMessage(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
    mode: "customer" | "demo" | "sandbox";
    message: string;
    clientMessageId?: string;
    correlationId?: string;
    now?: Date;
  }): Promise<{
    view: CustomerChatView;
    duplicateSkipped: boolean;
  }> {
    const record = await this.readRepo.loadCustomerChatRecord({
      conversationId: params.conversationId,
      brandId: params.brandId,
      customerId: params.customerId,
    });
    if (!record) {
      throw new AppError("Conversation not found or access denied.", 404, "CONVERSATION_NOT_FOUND");
    }

    if (record.isOptedOut || record.conversationStatus === ConversationStatus.OPTED_OUT) {
      throw new AppError(
        "Messaging is paused because you have opted out.",
        409,
        "CUSTOMER_OPTED_OUT"
      );
    }

    if (
      record.conversationStatus === ConversationStatus.CLOSED ||
      record.conversationStatus === ConversationStatus.RESOLVED
    ) {
      throw new AppError(
        "This delivery conversation is already closed.",
        409,
        "CONVERSATION_CLOSED"
      );
    }

    if (record.activeTakeoverStatus !== null || record.isAiPaused) {
      throw new AppError(
        "A support specialist is handling this conversation. Automated replies are paused.",
        409,
        "HUMAN_TAKEOVER_ACTIVE"
      );
    }

    const credentials = this.resolveTmsCredentials(record.tenantKeyId, params.mode !== "customer");
    const turn = await this.workflowEngine.handleCustomerMessage({
      conversationId: record.conversationId,
      customerMessage: params.message,
      providerMessageRef: params.clientMessageId ? `web_${params.clientMessageId}` : undefined,
      credentials,
      correlationId: params.correlationId,
      now: params.now,
    });

    const updated = await this.readRepo.loadCustomerChatRecord({
      conversationId: params.conversationId,
      brandId: params.brandId,
      customerId: params.customerId,
    });
    if (!updated) {
      throw new AppError("Conversation state unavailable.", 500, "CONVERSATION_RELOAD_FAILED");
    }

    return {
      view: this.toCustomerView(updated, params.mode !== "customer", params.now ?? new Date()),
      duplicateSkipped: turn.duplicateMessageSkipped,
    };
  }

  async requestHumanAssistance(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
    mode: "customer" | "demo" | "sandbox";
    reason?: string;
    now?: Date;
  }): Promise<CustomerChatView> {
    const record = await this.readRepo.loadCustomerChatRecord({
      conversationId: params.conversationId,
      brandId: params.brandId,
      customerId: params.customerId,
    });
    if (!record) {
      throw new AppError("Conversation not found or access denied.", 404, "CONVERSATION_NOT_FOUND");
    }

    if (record.isOptedOut || record.conversationStatus === ConversationStatus.OPTED_OUT) {
      throw new AppError(
        "Messaging is paused because you have opted out.",
        409,
        "CUSTOMER_OPTED_OUT"
      );
    }

    if (
      record.conversationStatus === ConversationStatus.CLOSED ||
      record.conversationStatus === ConversationStatus.RESOLVED
    ) {
      throw new AppError(
        "This delivery conversation is already closed.",
        409,
        "CONVERSATION_CLOSED"
      );
    }

    await this.takeoverService.requestTakeover({
      brandId: record.brandId,
      shipmentId: record.shipmentId,
      conversationId: record.conversationId,
      ndrEventId: record.ndrEventId,
      reason: params.reason?.trim() || "Customer requested human assistance in web chat.",
      actorId: record.customerId,
    });

    const updated = await this.readRepo.loadCustomerChatRecord({
      conversationId: params.conversationId,
      brandId: params.brandId,
      customerId: params.customerId,
    });
    if (!updated) {
      throw new AppError("Conversation state unavailable.", 500, "CONVERSATION_RELOAD_FAILED");
    }

    return this.toCustomerView(updated, params.mode !== "customer", params.now ?? new Date());
  }
}
