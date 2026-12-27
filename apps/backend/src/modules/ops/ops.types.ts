import type {
  ConversationChannel,
  ConversationStatus,
  DeliverySlot,
  HumanTakeoverStatus,
  LanguageCode,
  NdrProcessingStatus,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  ResolutionOutcome,
  ShipmentOperationType,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import type { MlNdrPrediction } from "../ml";

export interface OpsBrandOption {
  id: string;
  code: string;
  name: string;
}

export interface OpsAnalyticsFilters {
  brandIds: string[] | null;
  dateFrom?: Date;
  dateTo?: Date;
  reasonCode?: NdrReasonCode;
  shipmentStatus?: ShipmentStatus;
  conversationStatus?: ConversationStatus;
  operationStatus?: OperationStatus;
}

export interface OpsAnalyticsResult {
  totalNdrShipments: number;
  customersContacted: number;
  conversationsInitiated: number;
  conversationsResolved: number;
  reattemptsScheduled: number;
  addressUpdatesCompleted: number;
  prepaidSwitchesCompleted: number;
  rtoInitiated: number;
  rtoConfirmed: number;
  physicallyDelivered: number;
  rescueActionSuccessRatePercent: number | null;
  verifiedDeliveryRatePercent: number | null;
  averageTimeToResolutionMinutes: number | null;
  averageTimeToFirstContactMinutes: number | null;
  humanTakeoverCount: number;
  humanTakeoverRatePercent: number | null;
  operationsByStatus: Record<OperationStatus, number>;
  reminders: {
    scheduled: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
  ndrReasonBreakdown: Array<{ reasonCode: NdrReasonCode; count: number }>;
  shipmentStatusBreakdown: Array<{ status: ShipmentStatus; count: number }>;
  conversationStatusBreakdown: Array<{ status: ConversationStatus; count: number }>;
  metricDefinitions: Record<string, string>;
}

export interface OpsBrandConfigItem {
  id: string;
  brandId: string;
  brandCode: string;
  brandName: string;
  version: number;
  communicationTone: string;
  supportedLanguages: LanguageCode[];
  allowedActions: ShipmentOperationType[];
  maxReminders: number;
  isActive: boolean;
  updatedAt: string;
}

export interface OpsBrandConfigAuditItem {
  id: string;
  brandId: string;
  version: number;
  operatorId: string;
  changedFields: Record<string, unknown>;
  createdAt: string;
}

export interface OpsBrandConfigDetail {
  brand: OpsBrandOption;
  activeConfig: OpsBrandConfigItem;
  history: OpsBrandConfigItem[];
  audits: OpsBrandConfigAuditItem[];
}

export interface UpdateBrandConfigInput {
  brandId: string;
  operatorId: string;
  expectedVersion?: number;
  communicationTone: string;
  supportedLanguages: LanguageCode[];
  allowedActions: ShipmentOperationType[];
  maxReminders: number;
}

export interface OpsOverviewMetrics {
  totalNdrShipments: number;
  customersContacted: number;
  resolvedConversations: number;
  reattemptsScheduled: number;
  addressUpdated: number;
  prepaidSwitched: number;
  physicallyDelivered: number;
  rtoInitiatedOrConfirmed: number;
  optedOutCustomers: number;
  pendingHumanTakeovers: number;
  failedOrUnknownOperations: number;
  verifiedActionRatePercent: number;
  verifiedDeliveryRatePercent: number | null;
  rescueOutcomesPendingVerification: number;
  metricDefinitions: Record<string, string>;
}

export interface OpsShipmentFilters {
  brandIds: string[] | null;
  search?: string;
  reasonCode?: NdrReasonCode;
  shipmentStatus?: ShipmentStatus;
  conversationStatus?: ConversationStatus;
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  pageSize: number;
  sortBy: "updatedAt" | "createdAt" | "awb";
  sortOrder: "asc" | "desc";
}

export interface OpsShipmentListItem {
  id: string;
  awb: string;
  brandId: string;
  brandName: string;
  paymentMode: PaymentMode;
  codAmount: string | null;
  shipmentStatus: ShipmentStatus;
  maskedPhone: string;
  city: string;
  pincode: string;
  latestNdrReason: NdrReasonCode | null;
  latestAttemptNo: number | null;
  latestAttemptAt: string | null;
  latestConversationId: string | null;
  latestConversationStatus: ConversationStatus | null;
  hasActiveTakeover: boolean;
  isOptedOut: boolean;
  updatedAt: string;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface OpsNdrEventSummary {
  id: string;
  externalNdrId: string;
  reasonCode: NdrReasonCode;
  courierRemark: string | null;
  attemptNo: number;
  attemptedAt: string;
  processingStatus: NdrProcessingStatus;
}

export interface OpsOperationSummary {
  id: string;
  operationType: ShipmentOperationType;
  status: OperationStatus;
  idempotencyKey: string;
  attemptCount: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface OpsMessageSummary {
  id: string;
  sequenceNo: number;
  senderType: "CUSTOMER" | "AI_AGENT" | "HUMAN_OPERATOR" | "SYSTEM";
  content: string;
  language: LanguageCode | null;
  createdAt: string;
}

export interface OpsConversationDetail {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  ndrEventId: string;
  channel: ConversationChannel;
  status: ConversationStatus;
  currentState: string;
  detectedLanguage: LanguageCode | null;
  isAiPaused: boolean;
  isOptedOut: boolean;
  hasActiveTakeover: boolean;
  startedAt: string;
  lastActivityAt: string;
  resolvedAt: string | null;
  state: {
    outcome: ResolutionOutcome | null;
    requestedDateIst: string | null;
    requestedSlot: DeliverySlot | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: PaymentMode | null;
    isConfirmedByCustomer: boolean;
  } | null;
  messages: OpsMessageSummary[];
}

export interface OpsConversationListItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  status: ConversationStatus;
  detectedLanguage: LanguageCode | null;
  isAiPaused: boolean;
  isOptedOut: boolean;
  hasActiveTakeover: boolean;
  currentState: string;
  messageCount: number;
  lastActivityAt: string;
}

export interface OpsTakeoverListItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  conversationId: string;
  conversationStatus: ConversationStatus;
  isAiPaused: boolean;
  reason: string;
  status: HumanTakeoverStatus;
  operatorRef: string | null;
  resolutionNotes: string | null;
  startedAt: string;
  endedAt: string | null;
  lastActivityAt: string;
}

export interface OpsTimelineItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  ndrEventId: string | null;
  conversationId: string | null;
  operationId: string | null;
  eventType: string;
  description: string;
  actorType: TimelineActorType;
  actorId: string | null;
  metadata: Record<string, unknown> | null;
  occurredAt: string;
}

export interface OpsShipmentDetail {
  id: string;
  awb: string;
  brandId: string;
  brandName: string;
  paymentMode: PaymentMode;
  codAmount: string | null;
  status: ShipmentStatus;
  maskedPhone: string;
  customerDisplayName: string | null;
  city: string;
  state: string | null;
  pincode: string;
  isOptedOut: boolean;
  createdAt: string;
  updatedAt: string;
  ndrEvents: OpsNdrEventSummary[];
  operations: OpsOperationSummary[];
  latestConversation: OpsConversationDetail | null;
  takeovers: OpsTakeoverListItem[];
  mlNdrPrediction?: MlNdrPrediction | null;
  timeline: OpsTimelineItem[];
}

export interface OpsRepository {
  listAuthorizedBrands(brandIds: string[] | null): Promise<OpsBrandOption[]>;
  getOverviewMetrics(brandIds: string[] | null): Promise<OpsOverviewMetrics>;
  listShipments(filters: OpsShipmentFilters): Promise<PaginatedResult<OpsShipmentListItem>>;
  getShipmentDetail(
    brandIds: string[] | null,
    shipmentId: string
  ): Promise<OpsShipmentDetail | null>;
  getShipmentTimeline(
    brandIds: string[] | null,
    shipmentId: string,
    limit?: number
  ): Promise<OpsTimelineItem[] | null>;
  listConversations(params: {
    brandIds: string[] | null;
    status?: ConversationStatus;
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsConversationListItem>>;
  getConversationDetail(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<OpsConversationDetail | null>;
  listTakeovers(params: {
    brandIds: string[] | null;
    status?: HumanTakeoverStatus;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTakeoverListItem>>;
  findTakeoverBrand(
    brandIds: string[] | null,
    takeoverId: string
  ): Promise<{ id: string; brandId: string; conversationId: string } | null>;
  findConversationBrand(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<{ id: string; brandId: string } | null>;
  listGlobalTimeline(params: {
    brandIds: string[] | null;
    eventType?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTimelineItem>>;
  getAnalytics(filters: OpsAnalyticsFilters): Promise<OpsAnalyticsResult>;
  listBrandConfigs(brandIds: string[] | null): Promise<OpsBrandConfigItem[]>;
  getBrandConfigDetail(
    brandIds: string[] | null,
    brandId: string
  ): Promise<OpsBrandConfigDetail | null>;
  updateBrandConfig(
    brandIds: string[] | null,
    input: UpdateBrandConfigInput
  ): Promise<OpsBrandConfigDetail>;
}
