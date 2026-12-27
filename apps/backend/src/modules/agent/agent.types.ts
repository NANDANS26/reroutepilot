import type {
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  NdrReasonCode,
  PaymentMode,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import type { MlCustomerIntentPrediction } from "../ml";

export type AgentLanguage = LanguageCode;

export type AgentIntent =
  | "GREETING"
  | "REATTEMPT_REQUEST"
  | "DATE_SELECTION"
  | "SLOT_SELECTION"
  | "ADDRESS_UPDATE"
  | "LANDMARK_PROVIDED"
  | "PINCODE_PROVIDED"
  | "PREPAID_REQUEST"
  | "DELIVERY_REFUSAL"
  | "CUSTOMER_QUESTION"
  | "CLARIFICATION_REQUIRED"
  | "OPT_OUT"
  | "ABUSIVE_MESSAGE"
  | "OFF_TOPIC"
  | "CONFIRMATION"
  | "CANCELLATION"
  | "UNKNOWN";

export type SuggestedNextStep =
  | "COLLECT_INFO"
  | "VALIDATE_DATE"
  | "VALIDATE_ADDRESS"
  | "VALIDATE_PINCODE"
  | "REQUEST_CONFIRMATION"
  | "READY_FOR_BACKEND_EXECUTION"
  | "HANDLE_REFUSAL"
  | "HANDLE_OPT_OUT"
  | "ESCALATE_HUMAN"
  | "CLOSE_POLITELY"
  | "REDIRECT_TOPIC";

export interface ExtractedEntities {
  requestedDateExpression: string | null;
  requestedDateIso: string | null;
  requestedSlot: DeliverySlot | null;
  dateConfirmation: "CONFIRMED" | "REJECTED" | "UNCERTAIN" | null;
  addressLine1: string | null;
  landmark: string | null;
  city: string | null;
  pincode: string | null;
  addressAppearsIncomplete: boolean | null;
  isCorrectingAddress: boolean | null;
  wantsPrepaid: boolean | null;
  askingAboutCod: boolean | null;
  prepaidConfirmed: boolean | null;
  customerConfirmation: "POSITIVE" | "NEGATIVE" | "REFUSAL" | "UNCLEAR" | "MORE_INFO" | null;
}

export interface AgentSafetyFlags {
  promptInjectionDetected: boolean;
  refundOrDiscountRequested: boolean;
  abuseDetected: boolean;
  optOutDetected: boolean;
  unsupportedPromiseAttempted: boolean;
}

export interface AgentStructuredOutput {
  detectedLanguage: AgentLanguage;
  intent: AgentIntent;
  confidence: number;
  extractedEntities: ExtractedEntities;
  clarificationRequired: boolean;
  clarificationReason: string | null;
  suggestedResponse: string;
  suggestedNextStep: SuggestedNextStep;
  safetyFlags: AgentSafetyFlags;
  reasoning: string;
}

export interface BrandAgentConfig {
  brandId: string;
  version: number;
  communicationTone: string;
  supportedLanguages: AgentLanguage[];
  allowedActions: ShipmentOperationType[];
  maxReminders: number;
}

export interface BoundedMessageItem {
  senderType: "CUSTOMER" | "AI_AGENT" | "HUMAN_OPERATOR" | "SYSTEM";
  content: string;
  language: AgentLanguage | null;
}

export interface AgentContextInput {
  brandId: string;
  conversationId: string;
  conversationStatus: ConversationStatus;
  currentState: string;
  ndrReasonCode: NdrReasonCode;
  courierRemark: string | null;
  shipmentStatus: ShipmentStatus;
  paymentMode: PaymentMode;
  city: string;
  detectedLanguage: AgentLanguage | null;
  pendingQuestion: string | null;
  confirmedState: {
    requestedDateIso: string | null;
    requestedSlot: DeliverySlot | null;
    addressLine1: string | null;
    landmark: string | null;
    city: string | null;
    pincode: string | null;
    paymentPreference: PaymentMode | null;
    isConfirmedByCustomer: boolean;
  };
  recentMessages: BoundedMessageItem[];
  brandConfig?: Partial<BrandAgentConfig> | null;
}

export interface LlmTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LlmGenerateRequest {
  systemInstruction: string;
  userPrompt: string;
  correlationId?: string;
}

export interface LlmGenerateResponse {
  provider: string;
  modelName: string;
  rawText: string;
  latencyMs: number;
  tokenUsage?: LlmTokenUsage;
}

export interface LlmProvider {
  readonly providerName: string;
  readonly modelName: string;
  generateStructuredJson(request: LlmGenerateRequest): Promise<LlmGenerateResponse>;
}

export interface AgentOrchestrationResult {
  output: AgentStructuredOutput;
  metadata: {
    promptVersion: string;
    provider: string;
    modelName: string;
    latencyMs: number;
    tokenUsage?: LlmTokenUsage;
    usedFallback: boolean;
    fallbackReason?: string;
    deterministicOptOut: boolean;
    languageSupportedByBrand: boolean;
    validationError?: string;
    mlIntentPrediction?: MlCustomerIntentPrediction | null;
  };
}
