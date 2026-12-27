import type {
  ConversationStatus,
  DeliverySlot,
  HumanTakeoverStatus,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import type { WorkflowState } from "../workflow";

export type CustomerActionStage =
  | "MESSAGE_ACCEPTED"
  | "AGENT_PROCESSING"
  | "AGENT_RESPONSE_COMPLETED"
  | "AWAITING_CONFIRMATION"
  | "ACTION_PENDING_VERIFICATION"
  | "ACTION_SUCCEEDED"
  | "ACTION_FAILED"
  | "HUMAN_TAKEOVER_REQUESTED"
  | "CONVERSATION_CLOSED"
  | "CUSTOMER_OPTED_OUT";

export type CustomerMessageSender = "CUSTOMER" | "ASSISTANT" | "HUMAN_AGENT" | "SYSTEM";

export interface CustomerMessageView {
  id: string;
  sequenceNo: number;
  sender: CustomerMessageSender;
  text: string;
  language: LanguageCode;
  createdAt: string;
}

export interface CustomerShipmentSummary {
  awb: string;
  brandName: string;
  deliveryStatusLabel: string;
  failedReasonLabel: string;
  paymentMode: PaymentMode;
  itemsSummary: Array<{ name: string; quantity: number }> | null;
}

export interface CustomerAvailableDateOption {
  isoDate: string;
  label: string;
}

export type CustomerStructuredPrompt =
  | {
      kind: "NONE";
      awaitingConfirmation: false;
    }
  | {
      kind: "REATTEMPT_SLOTS";
      awaitingConfirmation: boolean;
      selectedDateIso: string | null;
      selectedSlot: DeliverySlot | null;
      availableDates: CustomerAvailableDateOption[];
      availableSlots: DeliverySlot[];
    }
  | {
      kind: "ADDRESS_FORM";
      awaitingConfirmation: boolean;
      line1: string | null;
      landmark: string | null;
      city: string | null;
      pincode: string | null;
    }
  | {
      kind: "PREPAID_CONFIRM";
      awaitingConfirmation: boolean;
      currentPaymentMode: PaymentMode;
    }
  | {
      kind: "RTO_CONFIRM";
      awaitingConfirmation: boolean;
    };

export interface CustomerHumanTakeoverView {
  active: boolean;
  status: "NONE" | "REQUESTED" | "IN_PROGRESS" | "RESOLVED";
}

export interface CustomerOperationOutcomeView {
  type: ShipmentOperationType;
  status: "PENDING" | "SUCCEEDED" | "FAILED" | "UNKNOWN";
  customerMessage: string;
}

export interface CustomerChatView {
  conversationId: string;
  isDemo: boolean;
  language: LanguageCode;
  actionStage: CustomerActionStage;
  canReply: boolean;
  optedOut: boolean;
  closed: boolean;
  humanTakeover: CustomerHumanTakeoverView;
  shipment: CustomerShipmentSummary;
  messages: CustomerMessageView[];
  structuredPrompt: CustomerStructuredPrompt;
  lastOperationOutcome: CustomerOperationOutcomeView | null;
}

export interface ChatPersistedRecord {
  conversationId: string;
  brandId: string;
  customerId: string;
  shipmentId: string;
  ndrEventId: string;
  tenantKeyId: string;
  brandName: string;
  awb: string;
  shipmentStatus: ShipmentStatus;
  paymentMode: PaymentMode;
  itemsSummary: Array<{ name: string; quantity: number }> | null;
  ndrReasonCode: NdrReasonCode;
  conversationStatus: ConversationStatus;
  workflowState: WorkflowState;
  detectedLanguage: LanguageCode | null;
  isAiPaused: boolean;
  isOptedOut: boolean;
  activeTakeoverStatus: HumanTakeoverStatus | null;
  latestTakeoverStatus: HumanTakeoverStatus | null;
  state: {
    requestedDateIso: string | null;
    requestedSlot: DeliverySlot | null;
    correctedAddressLine1: string | null;
    correctedLandmark: string | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: PaymentMode | null;
    isConfirmedByCustomer: boolean;
  };
  latestOperation: {
    type: ShipmentOperationType;
    status: OperationStatus;
  } | null;
  messages: CustomerMessageView[];
}

export interface ChatReadRepository {
  loadCustomerChatRecord(params: {
    conversationId: string;
    brandId: string;
    customerId: string;
  }): Promise<ChatPersistedRecord | null>;
}

export type DemoScenarioId =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "FUTURE_DELIVERY_REQUESTED"
  | "COD_NOT_READY"
  | "CUSTOMER_REFUSED"
  | "OTHER";

export type DemoFailureMode =
  | "NONE"
  | "TMS_FAILURE"
  | "TMS_TIMEOUT"
  | "INVALID_SLOT"
  | "ADDRESS_REJECTED";

export interface DemoJourneyView {
  conversationId: string;
  isSynthetic: true;
  sourceLabel: "SYNTHETIC_DEMO_EVENT";
  failureSimulation: DemoFailureMode;
  shipment: {
    id: string;
    awb: string;
    brandName: string;
    paymentMode: PaymentMode;
    codAmount: string | null;
    status: ShipmentStatus;
    city: string;
    pincode: string;
  };
  ndr: {
    id: string;
    reasonCode: NdrReasonCode;
    attemptNo: number;
    attemptedAt: string;
    processingStatus: string;
  };
  workflow: {
    workflowState: WorkflowState;
    conversationStatus: ConversationStatus;
    optedOut: boolean;
    humanTakeoverActive: boolean;
    isConfirmedByCustomer: boolean;
    requestedDateIso: string | null;
    requestedSlot: DeliverySlot | null;
    correctedAddressLine1: string | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: PaymentMode | null;
  };
  aiActivity: {
    provider: string;
    mode: "LIVE_GEMINI" | "DETERMINISTIC_DEMO" | "FALLBACK";
    tmsAdapterMode: "DRY_RUN_DEMO_TMS";
    detectedLanguage: LanguageCode;
    currentIntent: string | null;
    shadowRecommendedAction: string | null;
    authoritativeAction: string | null;
    readinessStatus: string;
    executedAction: string | null;
    executionStatus: string | null;
  };
  tmsExecution: {
    operationType: ShipmentOperationType;
    status: OperationStatus;
    idempotencyKey: string;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    completedAt: string | null;
  } | null;
  timeline: Array<{
    eventType: string;
    description: string;
    actorType: string;
    occurredAt: string;
  }>;
  chatView: CustomerChatView;
}
