import type { OperationStatus, ShipmentOperationType } from "@prisma/client";

export type TmsNdrStatusFilter = "open" | "closed";
export type TmsDeliverySlot = "morning" | "afternoon" | "evening";

export interface TmsConfig {
  baseUrl: string;
  timeoutMs?: number;
  rateLimitPerMinute?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  defaultPerPage?: number;
  maxPages?: number;
}

export interface TmsRequestOptions {
  correlationId?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /**
   * Controls whether timeouts / connection resets after sending a request may be
   * automatically retried. Defaults to true for GET and false for POST writes
   * so lost write responses become UNKNOWN for reconciliation instead of risking duplicates.
   */
  retryOnAmbiguousFailure?: boolean;
}

export interface TmsNdrRecord {
  ndr_id: string;
  awb: string;
  brand?: string;
  reason_code?: string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at?: string;
  payment_mode?: string;
  cod_amount?: number;
  status?: string;
  [key: string]: unknown;
}

export interface TmsNdrPageResponse {
  items: TmsNdrRecord[];
  page: number;
  perPage: number;
  nextPage: number | null;
  raw?: Record<string, unknown>;
}

export interface TmsPaginationResult<T> {
  items: T[];
  pagesFetched: number;
  nextPage: number | null;
  completed: boolean;
  error?: Error;
}

export interface TmsShipmentTimelineEntry {
  event?: string;
  type?: string;
  status?: string;
  at?: string;
  timestamp?: string;
  note?: string;
  reason?: string;
  date?: string;
  slot?: string;
  pincode?: string;
  mode?: string;
  [key: string]: unknown;
}

export interface TmsShipmentResponse {
  awb: string;
  status?: string;
  payment_mode?: string;
  address?: {
    line1?: string;
    landmark?: string;
    city?: string;
    pincode?: string;
    [key: string]: unknown;
  };
  timeline?: TmsShipmentTimelineEntry[];
  [key: string]: unknown;
}

export interface TmsPincodeResponse {
  pincode: string;
  serviceable?: boolean;
  [key: string]: unknown;
}

export interface TmsReattemptPayload {
  date: string; // YYYY-MM-DD (IST)
  slot: TmsDeliverySlot;
  note?: string;
}

export interface TmsAddressPayload {
  line1: string;
  landmark: string;
  city: string;
  pincode: string;
}

export interface TmsPaymentModePayload {
  mode: "prepaid";
}

export interface TmsRtoPayload {
  reason: string;
}

export interface TmsWriteResponse {
  statusCode: number;
  data: Record<string, unknown>;
  correlationId: string;
  idempotencyKey?: string;
}

export interface TmsOperationRecord {
  id: string;
  brandId: string;
  shipmentId: string;
  ndrEventId?: string | null;
  conversationId?: string | null;
  operationType: ShipmentOperationType;
  status: OperationStatus;
  idempotencyKey: string;
  requestReference?: string | null;
  requestMetadata?: Record<string, unknown> | null;
  responseMetadata?: Record<string, unknown> | null;
  attemptCount: number;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
}

export interface TmsReconciliationEvidence {
  reconciled: boolean;
  outcome: "SUCCEEDED" | "FAILED" | "INCONCLUSIVE";
  matchedBy?: string;
  observedStatus?: string;
  summary: string;
}
