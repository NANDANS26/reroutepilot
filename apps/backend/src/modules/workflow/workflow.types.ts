import type {
  ConversationChannel,
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  ResolutionOutcome,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import type { BrandAgentConfig, BoundedMessageItem } from "../agent";
import type { TmsTenantCredentials } from "../tms";

export type WorkflowState =
  | "NDR_RECEIVED"
  | "COLLECTING_INFO"
  | "AWAITING_CONFIRMATION"
  | "CONFIRMED"
  | "TMS_PENDING"
  | "TMS_SUCCEEDED"
  | "TMS_FAILED"
  | "TMS_UNKNOWN"
  | "COMPLETED"
  | "CANCELLED"
  | "ESCALATED"
  | "OPTED_OUT";

export interface WorkflowConversationBundle {
  brandId: string;
  tenantKeyId: string;
  customerId: string;
  customerPhoneHash: string;
  hasReliablePhoneIdentity: boolean;
  shipmentId: string;
  awb: string;
  shipmentStatus: ShipmentStatus;
  paymentMode: PaymentMode;
  shipmentCity: string;
  ndrEventId: string;
  ndrReasonCode: NdrReasonCode;
  courierRemark: string | null;
  conversationId: string;
  channel: ConversationChannel;
  conversationStatus: ConversationStatus;
  workflowState: WorkflowState;
  detectedLanguage: LanguageCode | null;
  isAiPaused: boolean;
  brandConfig: Partial<BrandAgentConfig> | null;
  state: {
    outcome: ResolutionOutcome | null;
    requestedDateIst: Date | null;
    requestedSlot: DeliverySlot | null;
    correctedAddressLine1: string | null;
    correctedLandmark: string | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: PaymentMode | null;
    isConfirmedByCustomer: boolean;
    confirmedAt: Date | null;
    resolvedAt: Date | null;
  };
  recentMessages: BoundedMessageItem[];
}

export interface WorkflowStartInput {
  brandId: string;
  shipmentId: string;
  ndrEventId: string;
  channel?: ConversationChannel;
  preferredLanguage?: LanguageCode | null;
}

export interface WorkflowMessageInput {
  conversationId: string;
  customerMessage: string;
  providerMessageRef?: string | null;
  credentials: TmsTenantCredentials;
  correlationId?: string;
  now?: Date;
}

export interface WorkflowTurnResult {
  conversationId: string;
  workflowState: WorkflowState;
  conversationStatus: ConversationStatus;
  language: LanguageCode;
  responseText: string;
  operationType?: ShipmentOperationType;
  operationStatus?: OperationStatus;
  idempotencyKey?: string;
  duplicateMessageSkipped: boolean;
  suppressed?: boolean;
  timelineEventsRecorded: string[];
}
