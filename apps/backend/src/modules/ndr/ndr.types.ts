import type {
  LanguageCode,
  NdrProcessingStatus,
  NdrReasonCode,
  PaymentMode,
  ShipmentStatus,
} from "@prisma/client";
import type { TmsNdrStatusFilter, TmsTenantCredentials } from "../tms";

export type NdrSyncStatus = "COMPLETE" | "PARTIAL" | "FAILED";

export type NdrSyncRecordOutcome =
  | "CREATED"
  | "UPDATED"
  | "UNCHANGED"
  | "INVALID"
  | "FAILED";

export interface NdrSyncContext {
  tenantKeyId: string;
  brandId: string;
  /**
   * Optional expected brand slug/name from tenant configuration.
   * When provided, incoming records with a conflicting `brand` string are rejected.
   */
  expectedBrandCode?: string;
  credentials: TmsTenantCredentials;
  phoneHashSecret: string;
  statusFilter?: TmsNdrStatusFilter;
  awb?: string;
  perPage?: number;
  maxPages?: number;
  correlationId?: string;
}

export interface NormalizedCustomerInput {
  externalCustomerRef: string | null;
  displayName: string | null;
  phoneHash: string;
  phoneLast4: string | null;
  hasPhone: boolean;
  preferredLanguage: LanguageCode | null;
}

export interface NormalizedAddressInput {
  line1: string | null;
  line2: string | null;
  landmark: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
}

export interface NormalizedItemSummary {
  sku: string;
  name: string;
  qty: number;
}

export interface NormalizedNdrRecord {
  externalNdrId: string;
  awb: string;
  incomingBrand: string | null;
  reasonCode: NdrReasonCode;
  rawReasonCode: string;
  courierRemark: string | null;
  attemptNo: number;
  attemptedAt: Date;
  paymentMode: PaymentMode;
  codAmount: string | null;
  isClosedInTms: boolean;
  customer: NormalizedCustomerInput;
  address: NormalizedAddressInput;
  itemsSummary: NormalizedItemSummary[] | null;
  /**
   * Sanitized non-PII metadata safe for persistence/auditing.
   */
  safeSourceMetadata: Record<string, unknown>;
}

export interface NdrSyncErrorDetail {
  externalNdrId?: string;
  awb?: string;
  stage: "retrieval" | "validation" | "persistence";
  code: string;
  message: string;
}

export interface NdrSyncResult {
  status: NdrSyncStatus;
  tenantKeyId: string;
  brandId: string;
  pagesFetched: number;
  paginationCompleted: boolean;
  totalFetched: number;
  processed: number;
  created: number;
  updated: number;
  unchanged: number;
  duplicatesSkipped: number;
  invalidCount: number;
  failedCount: number;
  errors: NdrSyncErrorDetail[];
}

export interface PersistedCustomerRecord {
  id: string;
  brandId: string;
  phoneHash: string;
  preferredLanguage: LanguageCode | null;
}

export interface PersistedShipmentRecord {
  id: string;
  tenantKeyId: string;
  brandId: string;
  customerId: string;
  awb: string;
  status: ShipmentStatus;
  paymentMode: PaymentMode;
  codAmount: string | null;
  addressLine1: string;
  addressLine2: string | null;
  landmark: string | null;
  city: string;
  state: string | null;
  pincode: string;
}

export interface PersistedNdrEventRecord {
  id: string;
  tenantKeyId: string;
  brandId: string;
  shipmentId: string;
  externalNdrId: string;
  reasonCode: NdrReasonCode;
  rawReasonCode: string | null;
  courierRemark: string | null;
  attemptNo: number;
  attemptedAt: Date;
  processingStatus: NdrProcessingStatus;
}
