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

export class NdrSyncService {
  constructor(
    private readonly tmsClient: TmsClient,
    private readonly repository: NdrSyncRepository
  ) {}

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
