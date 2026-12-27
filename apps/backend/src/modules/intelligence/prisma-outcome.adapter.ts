import {
  DataProvenance,
  OutcomeVerificationStatus,
  Prisma,
  type PrismaClient,
  RecoveryOutcomeType,
} from "@prisma/client";
import type {
  OutcomeEventInput,
  OutcomePersistenceAdapter,
  ShipmentOutcomeSnapshot,
} from "./recovery-outcome.service";

export class PrismaOutcomePersistenceAdapter implements OutcomePersistenceAdapter {
  constructor(private readonly prisma: PrismaClient) {}

  async findEventByIdempotencyKey(key: string): Promise<OutcomeEventInput | null> {
    const row = await this.prisma.recoveryOutcomeEvent.findUnique({
      where: { idempotencyKey: key },
    });
    if (!row) return null;
    return {
      idempotencyKey: row.idempotencyKey,
      brandId: row.brandId,
      shipmentId: row.shipmentId,
      ndrEventId: row.ndrEventId ?? undefined,
      conversationId: row.conversationId ?? undefined,
      outcomeType: row.outcomeType,
      verificationStatus: row.verificationStatus,
      provenance: row.provenance,
      sourceSystem: row.sourceSystem,
      sourceEventRef: row.sourceEventRef ?? undefined,
      actionAttempted: row.actionAttempted ?? undefined,
      actionTimestamp: row.actionTimestamp ?? undefined,
      occurredAt: row.occurredAt,
      metadata: (row.metadata as Record<string, unknown> | null) ?? undefined,
    };
  }

  async getShipmentState(shipmentId: string): Promise<ShipmentOutcomeSnapshot | null> {
    const row = await this.prisma.recoveryOutcomeState.findUnique({
      where: { shipmentId },
    });
    if (!row) return null;
    return {
      brandId: row.brandId,
      shipmentId: row.shipmentId,
      customerEngaged: row.customerEngaged,
      actionAccepted: row.actionAccepted,
      reattemptScheduled: row.reattemptScheduled,
      deliveredConfirmed: row.deliveredConfirmed,
      rtoConfirmed: row.rtoConfirmed,
      currentOutcome: row.currentOutcome,
      verificationStatus: row.verificationStatus,
      provenance: row.provenance,
      hasConflict: row.hasConflict,
      lastActionAttempted: row.lastActionAttempted ?? undefined,
      lastActionAt: row.lastActionAt ?? undefined,
      resolvedAt: row.resolvedAt ?? undefined,
    };
  }

  async saveEventAndState(
    event: OutcomeEventInput,
    state: ShipmentOutcomeSnapshot,
    isConflicting: boolean,
    conflictReason?: string
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.recoveryOutcomeEvent.create({
        data: {
          brandId: event.brandId,
          shipmentId: event.shipmentId,
          ndrEventId: event.ndrEventId,
          conversationId: event.conversationId,
          idempotencyKey: event.idempotencyKey,
          outcomeType: event.outcomeType,
          verificationStatus: event.verificationStatus,
          provenance: event.provenance,
          sourceSystem: event.sourceSystem,
          sourceEventRef: event.sourceEventRef,
          actionAttempted: event.actionAttempted,
          actionTimestamp: event.actionTimestamp,
          occurredAt: event.occurredAt,
          isConflicting,
          conflictReason,
          metadata: (event.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
        },
      });

      await tx.recoveryOutcomeState.upsert({
        where: { shipmentId: state.shipmentId },
        create: {
          brandId: state.brandId,
          shipmentId: state.shipmentId,
          customerEngaged: state.customerEngaged,
          actionAccepted: state.actionAccepted,
          reattemptScheduled: state.reattemptScheduled,
          deliveredConfirmed: state.deliveredConfirmed,
          rtoConfirmed: state.rtoConfirmed,
          currentOutcome: state.currentOutcome,
          verificationStatus: state.verificationStatus,
          provenance: state.provenance,
          hasConflict: state.hasConflict,
          lastActionAttempted: state.lastActionAttempted,
          lastActionAt: state.lastActionAt,
          resolvedAt: state.resolvedAt,
        },
        update: {
          customerEngaged: state.customerEngaged,
          actionAccepted: state.actionAccepted,
          reattemptScheduled: state.reattemptScheduled,
          deliveredConfirmed: state.deliveredConfirmed,
          rtoConfirmed: state.rtoConfirmed,
          currentOutcome: state.currentOutcome,
          verificationStatus: state.verificationStatus,
          provenance: state.provenance,
          hasConflict: state.hasConflict,
          lastActionAttempted: state.lastActionAttempted,
          lastActionAt: state.lastActionAt,
          resolvedAt: state.resolvedAt,
        },
      });
    });
  }

  async recordIngestionError(err: {
    brandId?: string;
    sourceSystem: string;
    idempotencyKey?: string;
    errorCode: string;
    errorMessage: string;
    payloadSummary?: Record<string, unknown>;
  }): Promise<void> {
    await this.prisma.outcomeIngestionError.create({
      data: {
        brandId: err.brandId,
        sourceSystem: err.sourceSystem,
        idempotencyKey: err.idempotencyKey,
        errorCode: err.errorCode,
        errorMessage: err.errorMessage,
        payloadSummary: (err.payloadSummary as Prisma.InputJsonValue | undefined) ?? undefined,
      },
    });
  }

  async findShipmentByAwbAndBrand(
    awb: string,
    brandId?: string
  ): Promise<{ id: string; brandId: string; awb: string; latestNdrEventId?: string } | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: {
        awb,
        ...(brandId ? { brandId } : {}),
      },
      include: {
        ndrEvents: {
          orderBy: { attemptedAt: "desc" },
          take: 1,
          select: { id: true },
        },
      },
    });
    if (!shipment) return null;
    return {
      id: shipment.id,
      brandId: shipment.brandId,
      awb: shipment.awb,
      latestNdrEventId: shipment.ndrEvents[0]?.id,
    };
  }

  async listSyncTargets(params: {
    brandIds: string[] | null;
    limit: number;
  }): Promise<Array<{ brandId: string; shipmentId: string; ndrEventId?: string; awb: string }>> {
    const shipments = await this.prisma.shipment.findMany({
      where: {
        ...(params.brandIds ? { brandId: { in: params.brandIds } } : {}),
        status: {
          notIn: ["DELIVERED", "RTO_CONFIRMED"],
        },
      },
      orderBy: { updatedAt: "desc" },
      take: params.limit,
      include: {
        ndrEvents: {
          orderBy: { attemptedAt: "desc" },
          take: 1,
          select: { id: true },
        },
      },
    });

    return shipments.map((s) => ({
      brandId: s.brandId,
      shipmentId: s.id,
      ndrEventId: s.ndrEvents[0]?.id,
      awb: s.awb,
    }));
  }

  async getOutcomeSummary(brandIds: string[] | null): Promise<{
    verifiedDelivered: number;
    verifiedRto: number;
    unverified: number;
    conflicting: number;
    totalEvents: number;
  }> {
    const where = brandIds ? { brandId: { in: brandIds } } : {};
    const [totalEvents, states] = await Promise.all([
      this.prisma.recoveryOutcomeEvent.count({ where }),
      this.prisma.recoveryOutcomeState.groupBy({
        by: ["currentOutcome", "verificationStatus"],
        where,
        _count: { _all: true },
      }),
    ]);
    let verifiedDelivered = 0;
    let verifiedRto = 0;
    let unverified = 0;
    let conflicting = 0;
    for (const s of states) {
      if (s.verificationStatus === OutcomeVerificationStatus.CONFLICTING) {
        conflicting += s._count._all;
      } else if (s.verificationStatus === OutcomeVerificationStatus.UNVERIFIED) {
        unverified += s._count._all;
      } else if (
        s.currentOutcome === RecoveryOutcomeType.DELIVERED &&
        s.verificationStatus === OutcomeVerificationStatus.VERIFIED
      ) {
        verifiedDelivered += s._count._all;
      } else if (
        s.currentOutcome === RecoveryOutcomeType.RTO &&
        s.verificationStatus === OutcomeVerificationStatus.VERIFIED
      ) {
        verifiedRto += s._count._all;
      }
    }
    return { verifiedDelivered, verifiedRto, unverified, conflicting, totalEvents };
  }

  static ensureObservedProvenance(): DataProvenance {
    return DataProvenance.OBSERVED;
  }
}
