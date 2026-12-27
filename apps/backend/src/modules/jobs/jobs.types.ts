import type {
  ConversationStatus,
  JobStatus,
  JobType,
  LanguageCode,
  NdrProcessingStatus,
  NdrReasonCode,
  ShipmentStatus,
} from "@prisma/client";
import type { BrandAgentConfig } from "../agent";

export interface JobRecord {
  id: string;
  conversationId: string;
  jobType: JobType;
  dedupeKey: string;
  status: JobStatus;
  scheduledFor: Date;
  attemptCount: number;
  maxAttempts: number;
  claimToken: string | null;
  leaseExpiresAt: Date | null;
  lastErrorCode: string | null;
  providerMessageRef: string | null;
  executedAt: Date | null;
  cancellationReason: string | null;
  metadata: Record<string, unknown> | null;
}

export interface ScheduleJobInput {
  conversationId: string;
  jobType: JobType;
  dedupeKey: string;
  scheduledFor: Date;
  maxAttempts?: number;
  metadata?: Record<string, unknown> | null;
}

export interface ClaimedJobResult {
  job: JobRecord;
  claimToken: string;
  recoveredFromExpiredLease: boolean;
}

export interface ReminderSendContext {
  brandId: string;
  tenantKeyId: string;
  customerId: string;
  customerPhoneHash: string;
  hasReliablePhoneIdentity: boolean;
  shipmentId: string;
  awb: string;
  shipmentStatus: ShipmentStatus;
  ndrEventId: string;
  ndrReasonCode: NdrReasonCode;
  ndrProcessingStatus: NdrProcessingStatus;
  conversationId: string;
  conversationStatus: ConversationStatus;
  detectedLanguage: LanguageCode | null;
  isAiPaused: boolean;
  reminderCount: number;
  hasCustomerReplyAfterOutreach: boolean;
  hasActiveTakeover: boolean;
  isCustomerOptedOut: boolean;
  brandConfig: Partial<BrandAgentConfig> | null;
}

export interface ReminderEligibilityResult {
  eligible: boolean;
  reason?: string;
}

export interface OutboundSendRequest {
  brandId: string;
  conversationId: string;
  customerId: string;
  content: string;
  language: LanguageCode;
  idempotencyKey: string;
  correlationId?: string;
}

export interface OutboundSendResponse {
  providerMessageRef: string;
  acceptedAt: Date;
}

export interface OutboundMessageProvider {
  sendMessage(request: OutboundSendRequest): Promise<OutboundSendResponse>;
}

export class OutboundProviderError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly outcomeUnknown: boolean;

  constructor(
    message: string,
    code: string,
    options: { retryable?: boolean; outcomeUnknown?: boolean } = {}
  ) {
    super(message);
    this.name = "OutboundProviderError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

export interface WorkerMetricsSnapshot {
  jobsScheduled: number;
  jobsClaimed: number;
  jobsCompleted: number;
  jobsFailed: number;
  jobsRetried: number;
  jobsRecovered: number;
  remindersSent: number;
  remindersSuppressed: number;
  duplicateJobsPrevented: number;
  optOutSuppressions: number;
}
