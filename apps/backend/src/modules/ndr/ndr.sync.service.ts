import { logger } from "../../config/logger";
import { sanitizeTmsMessage, type TmsClient, TmsError } from "../tms";
import { normalizeTmsNdrRecord } from "./ndr.mapper";
import { NdrIntegrityError, type NdrSyncRepository } from "./ndr.repository";
import type {
  NdrSyncContext,
  NdrSyncErrorDetail,
  NdrSyncResult,
  NdrSyncStatus,
} from "./ndr.types";
import { NdrValidationError } from "./ndr.validation";

export interface NdrSyncStateSummary {
  state: "IDLE" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED";
  tmsConfigured: boolean;
  lastSuccessfulSyncAt: string | null;
  lastAttemptedSyncAt: string | null;
  pagesFetched: number;
  recordsFetched: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsUnchanged: number;
  duplicatesSkipped: number;
  failedRecords: number;
  lastError: string | null;
}

export class NdrSyncService {
  private inFlightSync: Promise<NdrSyncResult> | null = null;
  private syncState: NdrSyncStateSummary = {
    state: "IDLE",
    tmsConfigured: true,
    lastSuccessfulSyncAt: null,
    lastAttemptedSyncAt: null,
    pagesFetched: 0,
    recordsFetched: 0,
    recordsCreated: 0,
    recordsUpdated: 0,
    recordsUnchanged: 0,
    duplicatesSkipped: 0,
    failedRecords: 0,
    lastError: null,
  };

  constructor(
    private readonly tmsClient: TmsClient,
    private readonly repository: NdrSyncRepository
  ) {}

  getSyncStatus(tmsConfigured = true): NdrSyncStateSummary {
    return { ...this.syncState, tmsConfigured };
  }

  isSyncRunning(): boolean {
    return this.inFlightSync !== null;
  }

  async syncAllBrandsFromTms(params: {
    tenantKeyId: string;
    credentials: import("../tms").TmsTenantCredentials;
    phoneHashSecret: string;
    statusFilter?: import("../tms").TmsNdrStatusFilter;
    startPage?: number;
    perPage?: number;
    maxPages?: number;
    correlationId?: string;
  }): Promise<NdrSyncResult> {
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    const run = (async (): Promise<NdrSyncResult> => {
      const startedAt = new Date().toISOString();
      this.syncState = {
        ...this.syncState,
        state: "RUNNING",
        lastAttemptedSyncAt: startedAt,
        lastError: null,
      };

      const errors: NdrSyncErrorDetail[] = [];
      const brandCache = new Map<string, { id: string; code: string; isActive: boolean }>();

      const pagination = await this.tmsClient.listAllNdrs(
        params.credentials,
        {
          status: params.statusFilter ?? "open",
          startPage: params.startPage ?? 1,
          perPage: Math.min(params.perPage ?? 50, 50),
          maxPages: params.maxPages ?? 4,
        },
        { correlationId: params.correlationId }
      );

      if (pagination.error && pagination.items.length === 0) {
        const msg = sanitizeTmsMessage(pagination.error.message);
        const code =
          pagination.error instanceof TmsError ? pagination.error.code : "TMS_RETRIEVAL_ERROR";
        errors.push({ stage: "retrieval", code, message: msg });
        this.syncState = {
          ...this.syncState,
          state: "FAILED",
          pagesFetched: pagination.pagesFetched,
          recordsFetched: 0,
          failedRecords: 0,
          lastError: msg,
        };
        return {
          status: "FAILED",
          tenantKeyId: params.tenantKeyId,
          brandId: "multi-brand",
          pagesFetched: pagination.pagesFetched,
          paginationCompleted: false,
          totalFetched: 0,
          processed: 0,
          created: 0,
          updated: 0,
          unchanged: 0,
          duplicatesSkipped: 0,
          invalidCount: 0,
          failedCount: 0,
          errors,
        };
      }

      if (pagination.error) {
        const msg = sanitizeTmsMessage(pagination.error.message);
        const code =
          pagination.error instanceof TmsError ? pagination.error.code : "TMS_RETRIEVAL_ERROR";
        errors.push({ stage: "retrieval", code, message: msg });
      }

      let created = 0;
      let updated = 0;
      let unchanged = 0;
      let duplicatesSkipped = 0;
      let invalidCount = 0;
      let failedCount = 0;

      for (const rawRecord of pagination.items) {
        const rawNdrId = typeof rawRecord?.ndr_id === "string" ? rawRecord.ndr_id : undefined;
        const rawAwb = typeof rawRecord?.awb === "string" ? rawRecord.awb : undefined;

        try {
          const normalized = normalizeTmsNdrRecord(rawRecord, {
            phoneHashSecret: params.phoneHashSecret,
            statusFilter: params.statusFilter ?? "open",
          });

          const rawBrand = normalized.incomingBrand ?? "Default Brand";
          let brand = brandCache.get(rawBrand.toLowerCase());
          if (!brand) {
            if (!this.repository.ensureBrandByCode) {
              throw new Error("Repository does not support multi-brand resolution.");
            }
            brand = await this.repository.ensureBrandByCode(rawBrand);
            brandCache.set(rawBrand.toLowerCase(), brand);
          }

          if (!brand.isActive) {
            unchanged += 1;
            continue;
          }

          const persisted = await this.repository.persistNormalizedNdr({
            tenantKeyId: params.tenantKeyId,
            brandId: brand.id,
            record: normalized,
          });

          if (persisted.outcome === "CREATED") created += 1;
          else if (persisted.outcome === "UPDATED") updated += 1;
          else {
            unchanged += 1;
            if (persisted.duplicateSkipped) duplicatesSkipped += 1;
          }
        } catch (error) {
          if (error instanceof NdrValidationError) {
            invalidCount += 1;
            errors.push({
              externalNdrId: rawNdrId,
              awb: rawAwb,
              stage: "validation",
              code: error.code,
              message: sanitizeTmsMessage(error.message),
            });
          } else {
            failedCount += 1;
            errors.push({
              externalNdrId: rawNdrId,
              awb: rawAwb,
              stage: "persistence",
              code: error instanceof NdrIntegrityError ? error.code : "SYNC_RECORD_FAILED",
              message: sanitizeTmsMessage(
                error instanceof Error ? error.message : "Failed to persist NDR record."
              ),
            });
          }
        }
      }

      const totalFetched = pagination.items.length;
      const processed = created + updated + unchanged;
      const hasErrors = errors.length > 0 || !pagination.completed;
      const status: NdrSyncStatus =
        totalFetched > 0 && processed === 0 ? "FAILED" : hasErrors ? "PARTIAL" : "COMPLETE";

      this.syncState = {
        state:
          status === "FAILED" ? "FAILED" : status === "PARTIAL" ? "PARTIAL" : "COMPLETED",
        tmsConfigured: true,
        lastSuccessfulSyncAt:
          status === "FAILED" ? this.syncState.lastSuccessfulSyncAt : new Date().toISOString(),
        lastAttemptedSyncAt: startedAt,
        pagesFetched: pagination.pagesFetched,
        recordsFetched: totalFetched,
        recordsCreated: created,
        recordsUpdated: updated,
        recordsUnchanged: unchanged,
        duplicatesSkipped,
        failedRecords: invalidCount + failedCount,
        lastError: errors[0]?.message ?? null,
      };

      logger.info(
        {
          tenantKeyId: params.tenantKeyId,
          status,
          pagesFetched: pagination.pagesFetched,
          totalFetched,
          processed,
          created,
          updated,
          unchanged,
          invalidCount,
          failedCount,
          correlationId: params.correlationId,
        },
        "tms_multi_brand_ndr_sync_completed"
      );

      return {
        status,
        tenantKeyId: params.tenantKeyId,
        brandId: "multi-brand",
        pagesFetched: pagination.pagesFetched,
        paginationCompleted: pagination.completed,
        totalFetched,
        processed,
        created,
        updated,
        unchanged,
        duplicatesSkipped,
        invalidCount,
        failedCount,
        errors,
      };
    })();

    this.inFlightSync = run;
    try {
      return await run;
    } finally {
      if (this.inFlightSync === run) {
        this.inFlightSync = null;
      }
    }
  }

  async syncTenantNdrs(context: NdrSyncContext): Promise<NdrSyncResult> {
    const errors: NdrSyncErrorDetail[] = [];

    const brand = await this.repository.findBrandById(context.brandId);
    if (!brand) {
      errors.push({
        stage: "validation",
        code: "BRAND_NOT_FOUND",
        message: `Brand ${context.brandId} does not exist.`,
      });
      return this.buildResult(context, "FAILED", 0, false, 0, 0, 0, 0, 0, 0, 0, errors);
    }

    if (!brand.isActive) {
      errors.push({
        stage: "validation",
        code: "BRAND_INACTIVE",
        message: `Brand ${brand.code} is inactive.`,
      });
      return this.buildResult(context, "FAILED", 0, false, 0, 0, 0, 0, 0, 0, 0, errors);
    }

    const expectedBrandCode = context.expectedBrandCode ?? brand.code;

    const pagination = await this.tmsClient.listAllNdrs(
      context.credentials,
      {
        status: context.statusFilter ?? "open",
        awb: context.awb,
        perPage: context.perPage ?? 50,
        maxPages: context.maxPages,
      },
      { correlationId: context.correlationId }
    );

    if (pagination.error) {
      const code =
        pagination.error instanceof TmsError ? pagination.error.code : "TMS_RETRIEVAL_ERROR";
      errors.push({
        stage: "retrieval",
        code,
        message: sanitizeTmsMessage(pagination.error.message),
      });

      if (pagination.items.length === 0) {
        logger.warn(
          {
            tenantKeyId: context.tenantKeyId,
            brandId: context.brandId,
            code,
            correlationId: context.correlationId,
          },
          "ndr_sync_retrieval_failed"
        );
        return this.buildResult(
          context,
          "FAILED",
          pagination.pagesFetched,
          false,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          errors
        );
      }
    }

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let duplicatesSkipped = 0;
    let invalidCount = 0;
    let failedCount = 0;

    for (const rawRecord of pagination.items) {
      const rawNdrId =
        typeof rawRecord?.ndr_id === "string" ? rawRecord.ndr_id : undefined;
      const rawAwb = typeof rawRecord?.awb === "string" ? rawRecord.awb : undefined;

      try {
        const normalized = normalizeTmsNdrRecord(rawRecord, {
          phoneHashSecret: context.phoneHashSecret,
          expectedBrandCode,
          statusFilter: context.statusFilter ?? "open",
        });

        const persisted = await this.repository.persistNormalizedNdr({
          tenantKeyId: context.tenantKeyId,
          brandId: context.brandId,
          record: normalized,
        });

        if (persisted.outcome === "CREATED") {
          created += 1;
        } else if (persisted.outcome === "UPDATED") {
          updated += 1;
        } else {
          unchanged += 1;
          if (persisted.duplicateSkipped) {
            duplicatesSkipped += 1;
          }
        }
      } catch (error) {
        if (error instanceof NdrValidationError) {
          invalidCount += 1;
          errors.push({
            externalNdrId: rawNdrId,
            awb: rawAwb,
            stage: "validation",
            code: error.code,
            message: sanitizeTmsMessage(error.message),
          });
        } else if (error instanceof NdrIntegrityError) {
          failedCount += 1;
          errors.push({
            externalNdrId: rawNdrId,
            awb: rawAwb,
            stage: "persistence",
            code: error.code,
            message: sanitizeTmsMessage(error.message),
          });
        } else {
          failedCount += 1;
          errors.push({
            externalNdrId: rawNdrId,
            awb: rawAwb,
            stage: "persistence",
            code: "SYNC_RECORD_FAILED",
            message: sanitizeTmsMessage(
              error instanceof Error ? error.message : "Failed to persist NDR record."
            ),
          });
        }
      }
    }

    const totalFetched = pagination.items.length;
    const processed = created + updated + unchanged;

    let status: NdrSyncStatus;
    if (!pagination.completed && processed === 0) {
      status = "FAILED";
    } else if (totalFetched > 0 && processed === 0 && (invalidCount > 0 || failedCount > 0)) {
      status = "FAILED";
    } else if (errors.length > 0 || !pagination.completed) {
      status = "PARTIAL";
    } else {
      status = "COMPLETE";
    }

    logger.info(
      {
        tenantKeyId: context.tenantKeyId,
        brandId: context.brandId,
        status,
        pagesFetched: pagination.pagesFetched,
        totalFetched,
        processed,
        created,
        updated,
        unchanged,
        invalidCount,
        failedCount,
        correlationId: context.correlationId,
      },
      "ndr_sync_completed"
    );

    return this.buildResult(
      context,
      status,
      pagination.pagesFetched,
      pagination.completed,
      totalFetched,
      processed,
      created,
      updated,
      unchanged,
      duplicatesSkipped,
      invalidCount,
      errors,
      failedCount
    );
  }

  private buildResult(
    context: NdrSyncContext,
    status: NdrSyncStatus,
    pagesFetched: number,
    paginationCompleted: boolean,
    totalFetched: number,
    processed: number,
    created: number,
    updated: number,
    unchanged: number,
    duplicatesSkipped: number,
    invalidCount: number,
    errors: NdrSyncErrorDetail[],
    failedCount = 0
  ): NdrSyncResult {
    return {
      status,
      tenantKeyId: context.tenantKeyId,
      brandId: context.brandId,
      pagesFetched,
      paginationCompleted,
      totalFetched,
      processed,
      created,
      updated,
      unchanged,
      duplicatesSkipped,
      invalidCount,
      failedCount,
      errors,
    };
  }
}
