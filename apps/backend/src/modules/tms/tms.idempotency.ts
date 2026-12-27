import { createHash } from "node:crypto";
import type { OperationStatus, Prisma, PrismaClient, ShipmentOperationType } from "@prisma/client";
import { TmsError } from "./tms.errors";
import type { TmsOperationRecord, TmsWriteResponse } from "./tms.types";

/**
 * Generates a stable, deterministic idempotency key for a logical operation.
 * Reusing the same logical scope guarantees retries always send the exact same key.
 */
export function generateIdempotencyKey(parts: {
  brandId: string;
  shipmentId: string;
  ndrEventId?: string | null;
  operationType: ShipmentOperationType;
  logicalActionId: string;
}): string {
  const canonical = [
    parts.brandId,
    parts.shipmentId,
    parts.ndrEventId ?? "no-ndr",
    parts.operationType,
    parts.logicalActionId,
  ].join("|");
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 32);
  return `op_${parts.operationType.toLowerCase()}_${digest}`;
}

export interface CreateOperationInput {
  brandId: string;
  shipmentId: string;
  ndrEventId?: string | null;
  conversationId?: string | null;
  operationType: ShipmentOperationType;
  idempotencyKey: string;
  requestReference?: string | null;
  requestMetadata?: Record<string, unknown> | null;
}

export interface TmsOperationStore {
  getOrCreatePending(input: CreateOperationInput): Promise<{
    record: TmsOperationRecord;
    created: boolean;
  }>;
  claimForExecution(id: string): Promise<TmsOperationRecord | null>;
  markSucceeded(id: string, responseMetadata: Record<string, unknown> | null): Promise<TmsOperationRecord>;
  markFailed(id: string, errorCode: string, errorMessage: string): Promise<TmsOperationRecord>;
  markUnknown(id: string, errorCode: string, errorMessage: string): Promise<TmsOperationRecord>;
  findByIdempotencyKey(idempotencyKey: string): Promise<TmsOperationRecord | null>;
}

/**
 * Prisma-backed operation store using the Phase 02 `ShipmentOperation` model.
 * Uses conditional updateMany inside claimForExecution to prevent concurrent
 * dispatch of the same logical operation.
 */
export class PrismaTmsOperationStore implements TmsOperationStore {
  constructor(private readonly prisma: PrismaClient) {}

  private mapRecord(row: {
    id: string;
    brandId: string;
    shipmentId: string;
    ndrEventId: string | null;
    conversationId: string | null;
    operationType: ShipmentOperationType;
    status: OperationStatus;
    idempotencyKey: string;
    requestReference: string | null;
    requestMetadata: Prisma.JsonValue | null;
    responseMetadata: Prisma.JsonValue | null;
    attemptCount: number;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
  }): TmsOperationRecord {
    return {
      ...row,
      requestMetadata: (row.requestMetadata as Record<string, unknown> | null) ?? null,
      responseMetadata: (row.responseMetadata as Record<string, unknown> | null) ?? null,
    };
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<TmsOperationRecord | null> {
    const found = await this.prisma.shipmentOperation.findUnique({ where: { idempotencyKey } });
    return found ? this.mapRecord(found) : null;
  }

  async getOrCreatePending(input: CreateOperationInput): Promise<{
    record: TmsOperationRecord;
    created: boolean;
  }> {
    const existing = await this.prisma.shipmentOperation.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return { record: this.mapRecord(existing), created: false };
    }

    const created = await this.prisma.shipmentOperation.create({
      data: {
        brandId: input.brandId,
        shipmentId: input.shipmentId,
        ndrEventId: input.ndrEventId ?? null,
        conversationId: input.conversationId ?? null,
        operationType: input.operationType,
        status: "PENDING",
        idempotencyKey: input.idempotencyKey,
        requestReference: input.requestReference ?? null,
        requestMetadata: (input.requestMetadata ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
    return { record: this.mapRecord(created), created: true };
  }

  async claimForExecution(id: string): Promise<TmsOperationRecord | null> {
    const updated = await this.prisma.shipmentOperation.updateMany({
      where: { id, status: "PENDING" },
      data: {
        status: "IN_PROGRESS",
        attemptCount: { increment: 1 },
        startedAt: new Date(),
      },
    });
    if (updated.count === 0) {
      return null;
    }
    const row = await this.prisma.shipmentOperation.findUniqueOrThrow({ where: { id } });
    return this.mapRecord(row);
  }

  async markSucceeded(
    id: string,
    responseMetadata: Record<string, unknown> | null
  ): Promise<TmsOperationRecord> {
    const row = await this.prisma.shipmentOperation.update({
      where: { id },
      data: {
        status: "SUCCEEDED",
        responseMetadata: (responseMetadata ?? undefined) as Prisma.InputJsonValue | undefined,
        completedAt: new Date(),
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    return this.mapRecord(row);
  }

  async markFailed(
    id: string,
    errorCode: string,
    errorMessage: string
  ): Promise<TmsOperationRecord> {
    const row = await this.prisma.shipmentOperation.update({
      where: { id },
      data: {
        status: "FAILED",
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage,
        completedAt: new Date(),
      },
    });
    return this.mapRecord(row);
  }

  async markUnknown(
    id: string,
    errorCode: string,
    errorMessage: string
  ): Promise<TmsOperationRecord> {
    const row = await this.prisma.shipmentOperation.update({
      where: { id },
      data: {
        status: "UNKNOWN",
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage,
      },
    });
    return this.mapRecord(row);
  }
}

export interface IdempotentExecutionResult {
  operation: TmsOperationRecord;
  executed: boolean;
  reusedExisting: boolean;
  response?: TmsWriteResponse;
}

/**
 * Coordinates safe write execution:
 * 1. Persists PENDING operation intent with stable idempotencyKey before calling TMS.
 * 2. Refuses to re-dispatch SUCCEEDED, IN_PROGRESS, or UNKNOWN operations blindly.
 * 3. Claims the operation atomically (PENDING -> IN_PROGRESS).
 * 4. Marks UNKNOWN (never blindly FAILED) when the TMS write outcome is ambiguous.
 */
export class TmsIdempotencyService {
  constructor(private readonly store: TmsOperationStore) {}

  async execute(
    input: CreateOperationInput,
    dispatch: (idempotencyKey: string) => Promise<TmsWriteResponse>
  ): Promise<IdempotentExecutionResult> {
    const { record, created } = await this.store.getOrCreatePending(input);

    if (!created && record.status !== "PENDING") {
      return {
        operation: record,
        executed: false,
        reusedExisting: true,
      };
    }

    const claimed = await this.store.claimForExecution(record.id);
    if (!claimed) {
      const latest = await this.store.findByIdempotencyKey(input.idempotencyKey);
      return {
        operation: latest ?? record,
        executed: false,
        reusedExisting: true,
      };
    }

    try {
      const response = await dispatch(claimed.idempotencyKey);
      const completed = await this.store.markSucceeded(claimed.id, {
        statusCode: response.statusCode,
        correlationId: response.correlationId,
        data: response.data,
      });
      return {
        operation: completed,
        executed: true,
        reusedExisting: !created,
        response,
      };
    } catch (error) {
      const code = error instanceof TmsError ? error.code : "TMS_UNKNOWN_ERROR";
      const message =
        error instanceof Error ? error.message : "Unknown error during TMS write execution.";
      const isAmbiguous = !(error instanceof TmsError) || error.outcomeUnknown;

      const updated = isAmbiguous
        ? await this.store.markUnknown(claimed.id, code, message)
        : await this.store.markFailed(claimed.id, code, message);

      return {
        operation: updated,
        executed: true,
        reusedExisting: !created,
      };
    }
  }
}
