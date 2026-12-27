export type LanguageCode = "EN" | "HI" | "HINGLISH" | "TA";

export type DeliverySlot = "MORNING" | "AFTERNOON" | "EVENING";

export type DemoScenarioId =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "FUTURE_DELIVERY_REQUESTED"
  | "COD_NOT_READY"
  | "CUSTOMER_REFUSED"
  | "OTHER";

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
  paymentMode: "COD" | "PREPAID";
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
      currentPaymentMode: "COD" | "PREPAID";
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
  type: string;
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
    paymentMode: "COD" | "PREPAID";
    codAmount: string | null;
    status: string;
    city: string;
    pincode: string;
  };
  ndr: {
    id: string;
    reasonCode: string;
    attemptNo: number;
    attemptedAt: string;
    processingStatus: string;
  };
  workflow: {
    workflowState: string;
    conversationStatus: string;
    optedOut: boolean;
    humanTakeoverActive: boolean;
    isConfirmedByCustomer: boolean;
    requestedDateIso: string | null;
    requestedSlot: DeliverySlot | null;
    correctedAddressLine1: string | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: "COD" | "PREPAID" | null;
  };
  aiActivity: {
    provider: string;
    mode?: "LIVE_GEMINI" | "DETERMINISTIC_DEMO" | "FALLBACK";
    tmsAdapterMode?: "DRY_RUN_DEMO_TMS";
    detectedLanguage: LanguageCode;
    currentIntent: string | null;
    shadowRecommendedAction: string | null;
    authoritativeAction: string | null;
    readinessStatus: string;
    executedAction: string | null;
    executionStatus: string | null;
  };
  tmsExecution: {
    operationType: string;
    status: "PENDING" | "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "UNKNOWN";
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
