import {
  NdrProcessingStatus,
  Prisma,
  type PrismaClient,
  TimelineActorType,
} from "@prisma/client";
import { planShipmentUpsert } from "./ndr.shipment.service";
import type {
  NdrSyncRecordOutcome,
  NormalizedNdrRecord,
  PersistedNdrEventRecord,
  PersistedShipmentRecord,
} from "./ndr.types";

export interface BrandSummary {
  id: string;
  code: string;
  isActive: boolean;
}

export interface PersistNdrRecordResult {
  outcome: Extract<NdrSyncRecordOutcome, "CREATED" | "UPDATED" | "UNCHANGED">;
  shipmentId: string;
  ndrEventId: string;
  duplicateSkipped: boolean;
}

export interface NdrSyncRepository {
  findBrandById(brandId: string): Promise<BrandSummary | null>;
  ensureBrandByCode?(brandCode: string): Promise<BrandSummary>;
  persistNormalizedNdr(params: {
    tenantKeyId: string;
    brandId: string;
    record: NormalizedNdrRecord;
  }): Promise<PersistNdrRecordResult>;
}

export class NdrIntegrityError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "NdrIntegrityError";
    this.code = code;
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

/**
 * Prisma-backed transactional repository for NDR synchronization.
 * Enforces composite tenant/brand integrity and deduplicates timeline events.
 */
export class PrismaNdrSyncRepository implements NdrSyncRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findBrandById(brandId: string): Promise<BrandSummary | null> {
    return this.prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true, code: true, isActive: true },
    });
  }

  async ensureBrandByCode(rawBrandCode: string): Promise<BrandSummary> {
    const normalizedName = rawBrandCode.trim() || "Default Brand";
    const code =
      normalizedName
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "DEFAULT";

    return this.prisma.brand.upsert({
      where: { code },
      update: {},
      create: { code, name: normalizedName },
      select: { id: true, code: true, isActive: true },
    });
  }

  async persistNormalizedNdr(params: {
    tenantKeyId: string;
    brandId: string;
    record: NormalizedNdrRecord;
  }): Promise<PersistNdrRecordResult> {
    const runTx = () =>
      this.prisma.$transaction(async (tx) => {
        const { tenantKeyId, brandId, record } = params;

        // 1. Resolve or create customer scoped by (brandId, phoneHash)
        const customer = await tx.customer.upsert({
          where: {
            brandId_phoneHash: {
              brandId,
              phoneHash: record.customer.phoneHash,
            },
          },
          update: {
            ...(record.customer.displayName ? { displayName: record.customer.displayName } : {}),
            ...(record.customer.externalCustomerRef
              ? { externalCustomerRef: record.customer.externalCustomerRef }
              : {}),
            ...(record.customer.preferredLanguage
              ? { preferredLanguage: record.customer.preferredLanguage }
              : {}),
          },
          create: {
            brandId,
            externalCustomerRef: record.customer.externalCustomerRef,
            displayName: record.customer.displayName,
            phoneHash: record.customer.phoneHash,
            phoneLast4: record.customer.phoneLast4,
            phone: null, // Restricted PII not duplicated during routine NDR sync
            preferredLanguage: record.customer.preferredLanguage,
          },
        });

        // 2. Resolve or upsert shipment scoped by (tenantKeyId, awb)
        const existingShipmentRaw = await tx.shipment.findUnique({
          where: {
            tenantKeyId_awb: {
              tenantKeyId,
              awb: record.awb,
            },
          },
        });

        if (existingShipmentRaw && existingShipmentRaw.brandId !== brandId) {
          throw new NdrIntegrityError(
            "TENANT_BRAND_MISMATCH",
            `Shipment ${record.awb} belongs to a different brand under tenant ${tenantKeyId}.`
          );
        }

        const existingShipment: PersistedShipmentRecord | null = existingShipmentRaw
          ? {
              ...existingShipmentRaw,
              codAmount: existingShipmentRaw.codAmount?.toFixed(2) ?? null,
            }
          : null;

        const shipmentPlan = planShipmentUpsert(existingShipment, record);
        let shipmentId: string;

        if (shipmentPlan.action === "CREATE") {
          const createdShipment = await tx.shipment.create({
            data: {
              tenantKeyId,
              brandId,
              customerId: customer.id,
              awb: record.awb,
              paymentMode: record.paymentMode,
              codAmount: shipmentPlan.codAmount,
              status: shipmentPlan.nextStatus,
              addressLine1: shipmentPlan.addressLine1,
              addressLine2: shipmentPlan.addressLine2,
              landmark: shipmentPlan.landmark,
              city: shipmentPlan.city,
              state: shipmentPlan.state,
              pincode: shipmentPlan.pincode,
              itemsSummary: (record.itemsSummary ?? undefined) as
                | Prisma.InputJsonValue
                | undefined,
            },
          });
          shipmentId = createdShipment.id;

          await tx.shipmentTimeline.create({
            data: {
              brandId,
              shipmentId,
              eventType: "SHIPMENT_CREATED",
              description: `Shipment ${record.awb} created during NDR synchronization.`,
              actorType: TimelineActorType.TMS,
              actorId: tenantKeyId,
              metadata: { awb: record.awb, paymentMode: record.paymentMode },
            },
          });
        } else if (shipmentPlan.action === "UPDATE" && existingShipment) {
          shipmentId = existingShipment.id;
          await tx.shipment.update({
            where: { id: shipmentId },
            data: {
              status: shipmentPlan.nextStatus,
              paymentMode: record.paymentMode,
              codAmount: shipmentPlan.codAmount,
              addressLine1: shipmentPlan.addressLine1,
              addressLine2: shipmentPlan.addressLine2,
              landmark: shipmentPlan.landmark,
              city: shipmentPlan.city,
              state: shipmentPlan.state,
              pincode: shipmentPlan.pincode,
              ...(record.itemsSummary
                ? { itemsSummary: record.itemsSummary as unknown as Prisma.InputJsonValue }
                : {}),
            },
          });

          await tx.shipmentTimeline.create({
            data: {
              brandId,
              shipmentId,
              eventType: "SHIPMENT_UPDATED",
              description: `Shipment ${record.awb} updated from TMS NDR sync.`,
              actorType: TimelineActorType.TMS,
              actorId: tenantKeyId,
              metadata: { changedFields: shipmentPlan.changedFields },
            },
          });
        } else {
          shipmentId = existingShipment!.id;
        }

        // 3. Deduplicate / upsert NDR event by (tenantKeyId, externalNdrId)
        const existingNdr: PersistedNdrEventRecord | null = await tx.ndrEvent.findUnique({
          where: {
            tenantKeyId_externalNdrId: {
              tenantKeyId,
              externalNdrId: record.externalNdrId,
            },
          },
        });

        if (!existingNdr) {
          const initialStatus = record.isClosedInTms
            ? NdrProcessingStatus.RESOLVED
            : NdrProcessingStatus.PENDING;

          const createdNdr = await tx.ndrEvent.create({
            data: {
              tenantKeyId,
              brandId,
              shipmentId,
              externalNdrId: record.externalNdrId,
              reasonCode: record.reasonCode,
              rawReasonCode: record.rawReasonCode,
              courierRemark: record.courierRemark,
              attemptNo: record.attemptNo,
              attemptedAt: record.attemptedAt,
              processingStatus: initialStatus,
              sourceMetadata: record.safeSourceMetadata as Prisma.InputJsonValue,
            },
          });

          await tx.shipmentTimeline.create({
            data: {
              brandId,
              shipmentId,
              ndrEventId: createdNdr.id,
              eventType: "NDR_DETECTED",
              description: `NDR ${record.externalNdrId} (${record.reasonCode}, attempt #${record.attemptNo}) detected.`,
              actorType: TimelineActorType.TMS,
              actorId: tenantKeyId,
              metadata: {
                externalNdrId: record.externalNdrId,
                reasonCode: record.reasonCode,
                attemptNo: record.attemptNo,
              },
            },
          });

          return {
            outcome: "CREATED" as const,
            shipmentId,
            ndrEventId: createdNdr.id,
            duplicateSkipped: false,
          };
        }

        // Guard against cross-shipment or cross-brand NDR corruption
        if (existingNdr.brandId !== brandId || existingNdr.shipmentId !== shipmentId) {
          throw new NdrIntegrityError(
            "NDR_SHIPMENT_MISMATCH",
            `NDR ${record.externalNdrId} is already linked to a different shipment or brand.`
          );
        }

        // Guard: older TMS event must NOT overwrite newer local event info
        if (record.attemptedAt.getTime() < existingNdr.attemptedAt.getTime()) {
          return {
            outcome: "UNCHANGED" as const,
            shipmentId,
            ndrEventId: existingNdr.id,
            duplicateSkipped: true,
          };
        }

        const nextProcessingStatus =
          record.isClosedInTms && existingNdr.processingStatus === NdrProcessingStatus.PENDING
            ? NdrProcessingStatus.RESOLVED
            : existingNdr.processingStatus;

        const hasNdrChanged =
          existingNdr.reasonCode !== record.reasonCode ||
          existingNdr.courierRemark !== record.courierRemark ||
          existingNdr.attemptNo !== record.attemptNo ||
          existingNdr.attemptedAt.getTime() !== record.attemptedAt.getTime() ||
          existingNdr.processingStatus !== nextProcessingStatus;

        if (!hasNdrChanged) {
          return {
            outcome: "UNCHANGED" as const,
            shipmentId,
            ndrEventId: existingNdr.id,
            duplicateSkipped: true,
          };
        }

        await tx.ndrEvent.update({
          where: { id: existingNdr.id },
          data: {
            reasonCode: record.reasonCode,
            rawReasonCode: record.rawReasonCode,
            courierRemark: record.courierRemark,
            attemptNo: record.attemptNo,
            attemptedAt: record.attemptedAt,
            processingStatus: nextProcessingStatus,
            sourceMetadata: record.safeSourceMetadata as Prisma.InputJsonValue,
          },
        });

        const isClosedTransition =
          existingNdr.processingStatus !== nextProcessingStatus &&
          nextProcessingStatus === NdrProcessingStatus.RESOLVED;

        await tx.shipmentTimeline.create({
          data: {
            brandId,
            shipmentId,
            ndrEventId: existingNdr.id,
            eventType: isClosedTransition ? "NDR_CLOSED" : "NDR_UPDATED",
            description: isClosedTransition
              ? `NDR ${record.externalNdrId} marked closed from TMS sync.`
              : `NDR ${record.externalNdrId} updated from TMS sync.`,
            actorType: TimelineActorType.TMS,
            actorId: tenantKeyId,
            metadata: {
              externalNdrId: record.externalNdrId,
              reasonCode: record.reasonCode,
              attemptNo: record.attemptNo,
            },
          },
        });

        return {
          outcome: "UPDATED" as const,
          shipmentId,
          ndrEventId: existingNdr.id,
          duplicateSkipped: false,
        };
      });

    try {
      return await runTx();
    } catch (error) {
      // Handle concurrent duplicate insertion race once by re-running transaction cleanly.
      if (isUniqueConstraintError(error)) {
        return runTx();
      }
      throw error;
    }
  }
}
