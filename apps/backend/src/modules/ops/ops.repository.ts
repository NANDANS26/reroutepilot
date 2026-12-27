import {
  ConversationStatus,
  HumanTakeoverStatus,
  JobStatus,
  JobType,
  MessageDeliveryStatus,
  MessageSenderType,
  NdrReasonCode,
  OperationStatus,
  OptOutStatus,
  Prisma,
  PrismaClient,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import { AppError } from "../../shared/appError";
import { sanitizeMetadata } from "../safety";
import type {
  OpsAnalyticsFilters,
  OpsAnalyticsResult,
  OpsBrandConfigDetail,
  OpsBrandConfigItem,
  OpsBrandOption,
  OpsConversationDetail,
  OpsConversationListItem,
  OpsOverviewMetrics,
  OpsRepository,
  OpsShipmentDetail,
  OpsShipmentFilters,
  OpsShipmentListItem,
  OpsTakeoverListItem,
  OpsTimelineItem,
  PaginatedResult,
  UpdateBrandConfigInput,
} from "./ops.types";

const ACTIVE_TAKEOVER_STATUSES: HumanTakeoverStatus[] = [
  HumanTakeoverStatus.REQUESTED,
  HumanTakeoverStatus.ASSIGNED,
  HumanTakeoverStatus.IN_PROGRESS,
  HumanTakeoverStatus.ACTIVE,
];

function formatMaskedPhone(phoneLast4: string | null | undefined): string {
  return phoneLast4 ? `****${phoneLast4}` : "Unavailable";
}

function buildBrandWhere(brandIds: string[] | null): { brandId?: { in: string[] } } {
  return brandIds ? { brandId: { in: brandIds } } : {};
}

export const SUCCESSFUL_OUTBOUND_DELIVERY_STATUSES: MessageDeliveryStatus[] = [
  MessageDeliveryStatus.DELIVERED,
  MessageDeliveryStatus.READ,
];

export const OUTBOUND_CONTACT_SENDER_TYPES: MessageSenderType[] = [
  MessageSenderType.AI_AGENT,
  MessageSenderType.SYSTEM,
];

export function isSuccessfulOutboundContactMessage(msg: {
  senderType: MessageSenderType | string;
  deliveryStatus?: MessageDeliveryStatus | null;
}): boolean {
  return (
    OUTBOUND_CONTACT_SENDER_TYPES.includes(msg.senderType as MessageSenderType) &&
    msg.deliveryStatus !== undefined &&
    msg.deliveryStatus !== null &&
    SUCCESSFUL_OUTBOUND_DELIVERY_STATUSES.includes(msg.deliveryStatus)
  );
}

export function computeVerifiedDeliveryRatePercent(
  physicallyDelivered: number,
  totalNdrShipments: number,
  deliveryEvidenceAvailable = true
): number | null {
  if (!deliveryEvidenceAvailable || totalNdrShipments <= 0) {
    return null;
  }
  return Number(((physicallyDelivered / totalNdrShipments) * 100).toFixed(1));
}

export const METRIC_DEFINITIONS: Record<string, string> = {
  totalNdrShipments: "Unique shipments with at least one persisted NDR event.",
  customersContacted:
    "Unique NDR shipments with at least one outbound AI_AGENT or SYSTEM message whose persisted deliveryStatus is DELIVERED or READ (excludes PENDING, SENT, FAILED, SUPPRESSED, and inbound CUSTOMER messages).",
  resolvedConversations:
    "Unique conversations in RESOLVED or CLOSED status.",
  reattemptsScheduled:
    "Unique shipments in REATTEMPT_SCHEDULED status (TMS-verified, distinct from physical delivery).",
  physicallyDelivered:
    "Unique shipments in DELIVERED status with verified delivery evidence.",
  verifiedActionRatePercent:
    "(Reattempts Scheduled + Address Updated + Prepaid Switched) / Total NDR Shipments * 100.",
  verifiedDeliveryRatePercent:
    "Physically Delivered / Total NDR Shipments * 100; returns 0 when delivery evidence exists and physicallyDelivered is 0; returns null only when totalNdrShipments is 0 or delivery evidence is unavailable.",
  pendingHumanTakeovers:
    "Human takeovers in REQUESTED, ASSIGNED, IN_PROGRESS, or ACTIVE status.",
  failedOrUnknownOperations:
    "ShipmentOperations in FAILED or UNKNOWN status requiring operator review.",
};

export class PrismaOpsRepository implements OpsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listAuthorizedBrands(brandIds: string[] | null): Promise<OpsBrandOption[]> {
    return this.prisma.brand.findMany({
      where: {
        isActive: true,
        ...(brandIds ? { id: { in: brandIds } } : {}),
      },
      orderBy: { name: "asc" },
      select: { id: true, code: true, name: true },
    });
  }

  async getOverviewMetrics(brandIds: string[] | null): Promise<OpsOverviewMetrics> {
    const scope = buildBrandWhere(brandIds);

    const [
      totalNdrShipments,
      customersContacted,
      resolvedConversations,
      reattemptsScheduled,
      addressUpdated,
      prepaidSwitched,
      physicallyDelivered,
      rtoInitiatedOrConfirmed,
      optedOutCustomers,
      pendingHumanTakeovers,
      failedOrUnknownOperations,
    ] = await Promise.all([
      this.prisma.shipment.count({
        where: { ...scope, ndrEvents: { some: {} } },
      }),
      this.prisma.shipment.count({
        where: {
          ...scope,
          ndrEvents: { some: {} },
          conversations: {
            some: {
              messages: {
                some: {
                  senderType: {
                    in: OUTBOUND_CONTACT_SENDER_TYPES,
                  },
                  deliveryStatus: {
                    in: SUCCESSFUL_OUTBOUND_DELIVERY_STATUSES,
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.conversation.count({
        where: {
          ...scope,
          status: { in: [ConversationStatus.RESOLVED, ConversationStatus.CLOSED] },
        },
      }),
      this.prisma.shipment.count({
        where: { ...scope, status: ShipmentStatus.REATTEMPT_SCHEDULED },
      }),
      this.prisma.shipment.count({
        where: { ...scope, status: ShipmentStatus.ADDRESS_UPDATED },
      }),
      this.prisma.shipment.count({
        where: { ...scope, status: ShipmentStatus.PREPAID_SWITCHED },
      }),
      this.prisma.shipment.count({
        where: { ...scope, status: ShipmentStatus.DELIVERED },
      }),
      this.prisma.shipment.count({
        where: {
          ...scope,
          status: { in: [ShipmentStatus.RTO_INITIATED, ShipmentStatus.RTO_CONFIRMED] },
        },
      }),
      this.prisma.customerOptOut.count({
        where: { ...scope, status: OptOutStatus.ACTIVE },
      }),
      this.prisma.humanTakeover.count({
        where: {
          ...scope,
          status: { in: ACTIVE_TAKEOVER_STATUSES },
        },
      }),
      this.prisma.shipmentOperation.count({
        where: {
          ...scope,
          status: { in: [OperationStatus.FAILED, OperationStatus.UNKNOWN] },
        },
      }),
    ]);

    const verifiedTmsActions = reattemptsScheduled + addressUpdated + prepaidSwitched;
    const verifiedActionRatePercent =
      totalNdrShipments > 0
        ? Number(((verifiedTmsActions / totalNdrShipments) * 100).toFixed(1))
        : 0;
    const verifiedDeliveryRatePercent = computeVerifiedDeliveryRatePercent(
      physicallyDelivered,
      totalNdrShipments,
      true
    );

    return {
      totalNdrShipments,
      customersContacted,
      resolvedConversations,
      reattemptsScheduled,
      addressUpdated,
      prepaidSwitched,
      physicallyDelivered,
      rtoInitiatedOrConfirmed,
      optedOutCustomers,
      pendingHumanTakeovers,
      failedOrUnknownOperations,
      verifiedActionRatePercent,
      verifiedDeliveryRatePercent,
      rescueOutcomesPendingVerification: Math.max(0, verifiedTmsActions - physicallyDelivered),
      metricDefinitions: METRIC_DEFINITIONS,
    };
  }

  async listShipments(filters: OpsShipmentFilters): Promise<PaginatedResult<OpsShipmentListItem>> {
    const where: Prisma.ShipmentWhereInput = {
      ...buildBrandWhere(filters.brandIds),
      ...(filters.shipmentStatus ? { status: filters.shipmentStatus } : {}),
      ...(filters.search
        ? {
            OR: [
              { awb: { contains: filters.search, mode: "insensitive" } },
              { externalShipmentId: { contains: filters.search, mode: "insensitive" } },
              { customer: { externalCustomerRef: { contains: filters.search, mode: "insensitive" } } },
            ],
          }
        : {}),
      ...(filters.reasonCode || filters.dateFrom || filters.dateTo
        ? {
            ndrEvents: {
              some: {
                ...(filters.reasonCode ? { reasonCode: filters.reasonCode } : {}),
                ...(filters.dateFrom || filters.dateTo
                  ? {
                      attemptedAt: {
                        ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
                        ...(filters.dateTo ? { lte: filters.dateTo } : {}),
                      },
                    }
                  : {}),
              },
            },
          }
        : {}),
      ...(filters.conversationStatus
        ? {
            conversations: {
              some: { status: filters.conversationStatus },
            },
          }
        : {}),
    };

    const skip = (filters.page - 1) * filters.pageSize;
    const orderBy: Prisma.ShipmentOrderByWithRelationInput = {
      [filters.sortBy]: filters.sortOrder,
    };

    const [total, rows] = await Promise.all([
      this.prisma.shipment.count({ where }),
      this.prisma.shipment.findMany({
        where,
        skip,
        take: filters.pageSize,
        orderBy,
        select: {
          id: true,
          awb: true,
          brandId: true,
          paymentMode: true,
          codAmount: true,
          status: true,
          city: true,
          pincode: true,
          updatedAt: true,
          brand: { select: { name: true } },
          customer: {
            select: {
              phoneLast4: true,
              phoneHash: true,
            },
          },
          ndrEvents: {
            orderBy: { attemptedAt: "desc" },
            take: 1,
            select: {
              reasonCode: true,
              attemptNo: true,
              attemptedAt: true,
            },
          },
          conversations: {
            orderBy: { lastActivityAt: "desc" },
            take: 1,
            select: {
              id: true,
              status: true,
              humanTakeovers: {
                where: { status: { in: ACTIVE_TAKEOVER_STATUSES } },
                take: 1,
                select: { id: true },
              },
            },
          },
        },
      }),
    ]);

    const phoneHashes = rows.map((r) => r.customer.phoneHash);
    const activeOptOuts =
      phoneHashes.length > 0
        ? await this.prisma.customerOptOut.findMany({
            where: {
              ...buildBrandWhere(filters.brandIds),
              phoneHash: { in: phoneHashes },
              status: OptOutStatus.ACTIVE,
            },
            select: { brandId: true, phoneHash: true },
          })
        : [];
    const optOutSet = new Set(activeOptOuts.map((o) => `${o.brandId}:${o.phoneHash}`));

    const items: OpsShipmentListItem[] = rows.map((r) => {
      const latestNdr = r.ndrEvents[0] ?? null;
      const latestConv = r.conversations[0] ?? null;
      return {
        id: r.id,
        awb: r.awb,
        brandId: r.brandId,
        brandName: r.brand.name,
        paymentMode: r.paymentMode,
        codAmount: r.codAmount ? r.codAmount.toFixed(2) : null,
        shipmentStatus: r.status,
        maskedPhone: formatMaskedPhone(r.customer.phoneLast4),
        city: r.city,
        pincode: r.pincode,
        latestNdrReason: latestNdr?.reasonCode ?? null,
        latestAttemptNo: latestNdr?.attemptNo ?? null,
        latestAttemptAt: latestNdr ? latestNdr.attemptedAt.toISOString() : null,
        latestConversationId: latestConv?.id ?? null,
        latestConversationStatus: latestConv?.status ?? null,
        hasActiveTakeover: (latestConv?.humanTakeovers.length ?? 0) > 0,
        isOptedOut: optOutSet.has(`${r.brandId}:${r.customer.phoneHash}`),
        updatedAt: r.updatedAt.toISOString(),
      };
    });

    return {
      items,
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    };
  }

  async getShipmentDetail(
    brandIds: string[] | null,
    shipmentId: string
  ): Promise<OpsShipmentDetail | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: {
        id: shipmentId,
        ...buildBrandWhere(brandIds),
      },
      include: {
        brand: { select: { name: true } },
        customer: {
          select: {
            displayName: true,
            phoneLast4: true,
            phoneHash: true,
          },
        },
        ndrEvents: {
          orderBy: { attemptedAt: "desc" },
        },
        operations: {
          orderBy: { createdAt: "desc" },
          take: 25,
        },
        timelineEvents: {
          orderBy: { occurredAt: "asc" },
          take: 100,
        },
        conversations: {
          orderBy: { lastActivityAt: "desc" },
          take: 1,
          select: {
            id: true,
            status: true,
            isAiPaused: true,
            lastActivityAt: true,
            humanTakeovers: {
              orderBy: { startedAt: "desc" },
              take: 15,
            },
          },
        },
      },
    });

    if (!shipment) {
      return null;
    }

    const optOut = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId: shipment.brandId,
          phoneHash: shipment.customer.phoneHash,
        },
      },
      select: { status: true },
    });

    const latestConv = shipment.conversations[0] ?? null;
    const latestConversation = latestConv
      ? await this.getConversationDetail(brandIds, latestConv.id)
      : null;

    return {
      id: shipment.id,
      awb: shipment.awb,
      brandId: shipment.brandId,
      brandName: shipment.brand.name,
      paymentMode: shipment.paymentMode,
      codAmount: shipment.codAmount ? shipment.codAmount.toFixed(2) : null,
      status: shipment.status,
      maskedPhone: formatMaskedPhone(shipment.customer.phoneLast4),
      customerDisplayName: shipment.customer.displayName,
      city: shipment.city,
      state: shipment.state,
      pincode: shipment.pincode,
      isOptedOut: optOut?.status === OptOutStatus.ACTIVE,
      createdAt: shipment.createdAt.toISOString(),
      updatedAt: shipment.updatedAt.toISOString(),
      ndrEvents: shipment.ndrEvents.map((e) => ({
        id: e.id,
        externalNdrId: e.externalNdrId,
        reasonCode: e.reasonCode,
        courierRemark: e.courierRemark,
        attemptNo: e.attemptNo,
        attemptedAt: e.attemptedAt.toISOString(),
        processingStatus: e.processingStatus,
      })),
      operations: shipment.operations.map((op) => ({
        id: op.id,
        operationType: op.operationType,
        status: op.status,
        idempotencyKey: op.idempotencyKey,
        attemptCount: op.attemptCount,
        lastErrorCode: op.lastErrorCode,
        lastErrorMessage: op.lastErrorMessage,
        startedAt: op.startedAt ? op.startedAt.toISOString() : null,
        completedAt: op.completedAt ? op.completedAt.toISOString() : null,
        createdAt: op.createdAt.toISOString(),
      })),
      latestConversation,
      takeovers: (latestConv?.humanTakeovers ?? []).map((t) => ({
        id: t.id,
        brandId: t.brandId,
        brandName: shipment.brand.name,
        shipmentId: t.shipmentId,
        awb: shipment.awb,
        conversationId: t.conversationId,
        conversationStatus: latestConv!.status,
        isAiPaused: latestConv!.isAiPaused,
        reason: t.reason,
        status: t.status,
        operatorRef: t.operatorRef,
        resolutionNotes: t.resolutionNotes,
        startedAt: t.startedAt.toISOString(),
        endedAt: t.endedAt ? t.endedAt.toISOString() : null,
        lastActivityAt: latestConv!.lastActivityAt.toISOString(),
      })),
      timeline: shipment.timelineEvents.map((ev) => ({
        id: ev.id,
        brandId: ev.brandId,
        brandName: shipment.brand.name,
        shipmentId: ev.shipmentId,
        awb: shipment.awb,
        ndrEventId: ev.ndrEventId,
        conversationId: ev.conversationId,
        operationId: ev.operationId,
        eventType: ev.eventType,
        description: ev.description,
        actorType: ev.actorType,
        actorId: ev.actorId,
        metadata:
          ev.metadata && typeof ev.metadata === "object"
            ? (sanitizeMetadata(ev.metadata as Record<string, unknown>) ?? null)
            : null,
        occurredAt: ev.occurredAt.toISOString(),
      })),
    };
  }

  async getShipmentTimeline(
    brandIds: string[] | null,
    shipmentId: string,
    limit = 100
  ): Promise<OpsTimelineItem[] | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: { id: shipmentId, ...buildBrandWhere(brandIds) },
      select: { id: true, awb: true, brand: { select: { name: true } } },
    });
    if (!shipment) {
      return null;
    }

    const events = await this.prisma.shipmentTimeline.findMany({
      where: { shipmentId: shipment.id, ...buildBrandWhere(brandIds) },
      orderBy: { occurredAt: "asc" },
      take: limit,
    });

    return events.map((ev) => ({
      id: ev.id,
      brandId: ev.brandId,
      brandName: shipment.brand.name,
      shipmentId: ev.shipmentId,
      awb: shipment.awb,
      ndrEventId: ev.ndrEventId,
      conversationId: ev.conversationId,
      operationId: ev.operationId,
      eventType: ev.eventType,
      description: ev.description,
      actorType: ev.actorType,
      actorId: ev.actorId,
      metadata:
        ev.metadata && typeof ev.metadata === "object"
          ? (sanitizeMetadata(ev.metadata as Record<string, unknown>) ?? null)
          : null,
      occurredAt: ev.occurredAt.toISOString(),
    }));
  }

  async listConversations(params: {
    brandIds: string[] | null;
    status?: ConversationStatus;
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsConversationListItem>> {
    const where: Prisma.ConversationWhereInput = {
      ...buildBrandWhere(params.brandIds),
      ...(params.status ? { status: params.status } : {}),
      ...(params.search
        ? {
            shipment: {
              awb: { contains: params.search, mode: "insensitive" },
            },
          }
        : {}),
    };

    const skip = (params.page - 1) * params.pageSize;
    const [total, rows] = await Promise.all([
      this.prisma.conversation.count({ where }),
      this.prisma.conversation.findMany({
        where,
        skip,
        take: params.pageSize,
        orderBy: { lastActivityAt: "desc" },
        select: {
          id: true,
          brandId: true,
          shipmentId: true,
          status: true,
          detectedLanguage: true,
          isAiPaused: true,
          currentState: true,
          lastActivityAt: true,
          brand: { select: { name: true } },
          shipment: {
            select: {
              awb: true,
              customer: { select: { phoneHash: true } },
            },
          },
          humanTakeovers: {
            where: { status: { in: ACTIVE_TAKEOVER_STATUSES } },
            take: 1,
            select: { id: true },
          },
          _count: { select: { messages: true } },
        },
      }),
    ]);

    const phoneHashes = rows.map((r) => r.shipment.customer.phoneHash);
    const optOuts =
      phoneHashes.length > 0
        ? await this.prisma.customerOptOut.findMany({
            where: {
              ...buildBrandWhere(params.brandIds),
              phoneHash: { in: phoneHashes },
              status: OptOutStatus.ACTIVE,
            },
            select: { brandId: true, phoneHash: true },
          })
        : [];
    const optOutSet = new Set(optOuts.map((o) => `${o.brandId}:${o.phoneHash}`));

    return {
      items: rows.map((r) => ({
        id: r.id,
        brandId: r.brandId,
        brandName: r.brand.name,
        shipmentId: r.shipmentId,
        awb: r.shipment.awb,
        status: r.status,
        detectedLanguage: r.detectedLanguage,
        isAiPaused: r.isAiPaused,
        isOptedOut: optOutSet.has(`${r.brandId}:${r.shipment.customer.phoneHash}`),
        hasActiveTakeover: r.humanTakeovers.length > 0,
        currentState: r.currentState,
        messageCount: r._count.messages,
        lastActivityAt: r.lastActivityAt.toISOString(),
      })),
      page: params.page,
      pageSize: params.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    };
  }

  async getConversationDetail(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<OpsConversationDetail | null> {
    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        ...buildBrandWhere(brandIds),
      },
      include: {
        brand: { select: { name: true } },
        shipment: {
          select: {
            awb: true,
            customer: { select: { phoneHash: true } },
          },
        },
        state: true,
        messages: {
          orderBy: { sequenceNo: "asc" },
          take: 200,
          select: {
            id: true,
            sequenceNo: true,
            senderType: true,
            content: true,
            language: true,
            createdAt: true,
          },
        },
        humanTakeovers: {
          where: { status: { in: ACTIVE_TAKEOVER_STATUSES } },
          take: 1,
          select: { id: true },
        },
      },
    });

    if (!conv) {
      return null;
    }

    const optOut = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId: conv.brandId,
          phoneHash: conv.shipment.customer.phoneHash,
        },
      },
      select: { status: true },
    });

    return {
      id: conv.id,
      brandId: conv.brandId,
      brandName: conv.brand.name,
      shipmentId: conv.shipmentId,
      awb: conv.shipment.awb,
      ndrEventId: conv.ndrEventId,
      channel: conv.channel,
      status: conv.status,
      currentState: conv.currentState,
      detectedLanguage: conv.detectedLanguage,
      isAiPaused: conv.isAiPaused,
      isOptedOut: optOut?.status === OptOutStatus.ACTIVE,
      hasActiveTakeover: conv.humanTakeovers.length > 0,
      startedAt: conv.startedAt.toISOString(),
      lastActivityAt: conv.lastActivityAt.toISOString(),
      resolvedAt: conv.resolvedAt ? conv.resolvedAt.toISOString() : null,
      state: conv.state
        ? {
            outcome: conv.state.outcome,
            requestedDateIst: conv.state.requestedDateIst
              ? conv.state.requestedDateIst.toISOString().slice(0, 10)
              : null,
            requestedSlot: conv.state.requestedSlot,
            correctedCity: conv.state.correctedCity,
            correctedPincode: conv.state.correctedPincode,
            paymentPreference: conv.state.paymentPreference,
            isConfirmedByCustomer: conv.state.isConfirmedByCustomer,
          }
        : null,
      messages: conv.messages.map((m) => ({
        id: m.id,
        sequenceNo: m.sequenceNo,
        senderType: m.senderType,
        content: m.content,
        language: m.language,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async listTakeovers(params: {
    brandIds: string[] | null;
    status?: HumanTakeoverStatus;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTakeoverListItem>> {
    const where: Prisma.HumanTakeoverWhereInput = {
      ...buildBrandWhere(params.brandIds),
      ...(params.status ? { status: params.status } : {}),
    };

    const skip = (params.page - 1) * params.pageSize;
    const [total, rows] = await Promise.all([
      this.prisma.humanTakeover.count({ where }),
      this.prisma.humanTakeover.findMany({
        where,
        skip,
        take: params.pageSize,
        orderBy: { startedAt: "desc" },
        include: {
          brand: { select: { name: true } },
          conversation: {
            select: {
              status: true,
              isAiPaused: true,
              lastActivityAt: true,
              shipment: { select: { awb: true } },
            },
          },
        },
      }),
    ]);

    return {
      items: rows.map((t) => ({
        id: t.id,
        brandId: t.brandId,
        brandName: t.brand.name,
        shipmentId: t.shipmentId,
        awb: t.conversation.shipment.awb,
        conversationId: t.conversationId,
        conversationStatus: t.conversation.status,
        isAiPaused: t.conversation.isAiPaused,
        reason: t.reason,
        status: t.status,
        operatorRef: t.operatorRef,
        resolutionNotes: t.resolutionNotes,
        startedAt: t.startedAt.toISOString(),
        endedAt: t.endedAt ? t.endedAt.toISOString() : null,
        lastActivityAt: t.conversation.lastActivityAt.toISOString(),
      })),
      page: params.page,
      pageSize: params.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    };
  }

  async findTakeoverBrand(
    brandIds: string[] | null,
    takeoverId: string
  ): Promise<{ id: string; brandId: string; conversationId: string } | null> {
    return this.prisma.humanTakeover.findFirst({
      where: {
        id: takeoverId,
        ...buildBrandWhere(brandIds),
      },
      select: { id: true, brandId: true, conversationId: true },
    });
  }

  async findConversationBrand(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<{ id: string; brandId: string } | null> {
    return this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        ...buildBrandWhere(brandIds),
      },
      select: { id: true, brandId: true },
    });
  }

  async listGlobalTimeline(params: {
    brandIds: string[] | null;
    eventType?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTimelineItem>> {
    const where: Prisma.ShipmentTimelineWhereInput = {
      ...buildBrandWhere(params.brandIds),
      ...(params.eventType ? { eventType: params.eventType } : {}),
    };

    const skip = (params.page - 1) * params.pageSize;
    const [total, rows] = await Promise.all([
      this.prisma.shipmentTimeline.count({ where }),
      this.prisma.shipmentTimeline.findMany({
        where,
        skip,
        take: params.pageSize,
        orderBy: { occurredAt: "desc" },
        include: {
          brand: { select: { name: true } },
          shipment: { select: { awb: true } },
        },
      }),
    ]);

    return {
      items: rows.map((ev) => ({
        id: ev.id,
        brandId: ev.brandId,
        brandName: ev.brand.name,
        shipmentId: ev.shipmentId,
        awb: ev.shipment.awb,
        ndrEventId: ev.ndrEventId,
        conversationId: ev.conversationId,
        operationId: ev.operationId,
        eventType: ev.eventType,
        description: ev.description,
        actorType: ev.actorType,
        actorId: ev.actorId,
        metadata:
          ev.metadata && typeof ev.metadata === "object"
            ? (sanitizeMetadata(ev.metadata as Record<string, unknown>) ?? null)
            : null,
        occurredAt: ev.occurredAt.toISOString(),
      })),
      page: params.page,
      pageSize: params.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    };
  }

  async getAnalytics(filters: OpsAnalyticsFilters): Promise<OpsAnalyticsResult> {
    const shipmentWhere: Prisma.ShipmentWhereInput = {
      ...buildBrandWhere(filters.brandIds),
      ...(filters.shipmentStatus ? { status: filters.shipmentStatus } : {}),
      ndrEvents: {
        some: {
          ...(filters.reasonCode ? { reasonCode: filters.reasonCode } : {}),
          ...(filters.dateFrom || filters.dateTo
            ? {
                attemptedAt: {
                  ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
                  ...(filters.dateTo ? { lte: filters.dateTo } : {}),
                },
              }
            : {}),
        },
      },
      ...(filters.conversationStatus
        ? { conversations: { some: { status: filters.conversationStatus } } }
        : {}),
      ...(filters.operationStatus
        ? { operations: { some: { status: filters.operationStatus } } }
        : {}),
    };

    const matchedShipments = await this.prisma.shipment.findMany({
      where: shipmentWhere,
      select: {
        id: true,
        status: true,
        ndrEvents: {
          orderBy: { attemptedAt: "desc" },
          select: { reasonCode: true, attemptedAt: true },
        },
        conversations: {
          select: {
            id: true,
            status: true,
            startedAt: true,
            resolvedAt: true,
            messages: {
              where: {
                senderType: { in: OUTBOUND_CONTACT_SENDER_TYPES },
                deliveryStatus: { in: SUCCESSFUL_OUTBOUND_DELIVERY_STATUSES },
              },
              orderBy: { createdAt: "asc" },
              take: 1,
              select: { createdAt: true },
            },
            humanTakeovers: {
              select: { id: true },
            },
            reminderJobs: {
              where: { jobType: JobType.NDR_REMINDER },
              select: { status: true },
            },
          },
        },
        operations: {
          select: { operationType: true, status: true },
        },
      },
    });

    const totalNdrShipments = matchedShipments.length;
    let customersContacted = 0;
    let conversationsInitiated = 0;
    let conversationsResolved = 0;
    let reattemptsScheduled = 0;
    let addressUpdatesCompleted = 0;
    let prepaidSwitchesCompleted = 0;
    let rtoInitiated = 0;
    let rtoConfirmed = 0;
    let physicallyDelivered = 0;
    let shipmentsWithSucceededRescueOp = 0;
    let humanTakeoverCount = 0;
    let conversationsWithTakeover = 0;

    const resolutionDurationsMin: number[] = [];
    const firstContactDurationsMin: number[] = [];

    const operationsByStatus: Record<OperationStatus, number> = {
      PENDING: 0,
      IN_PROGRESS: 0,
      SUCCEEDED: 0,
      FAILED: 0,
      UNKNOWN: 0,
    };

    const reminders = { scheduled: 0, completed: 0, failed: 0, cancelled: 0 };
    const reasonCounts = new Map<NdrReasonCode, number>();
    const shipmentStatusCounts = new Map<ShipmentStatus, number>();
    const convStatusCounts = new Map<ConversationStatus, number>();

    for (const ship of matchedShipments) {
      shipmentStatusCounts.set(ship.status, (shipmentStatusCounts.get(ship.status) ?? 0) + 1);
      if (ship.status === ShipmentStatus.REATTEMPT_SCHEDULED) reattemptsScheduled += 1;
      if (ship.status === ShipmentStatus.RTO_INITIATED) rtoInitiated += 1;
      if (ship.status === ShipmentStatus.RTO_CONFIRMED) rtoConfirmed += 1;
      if (ship.status === ShipmentStatus.DELIVERED) physicallyDelivered += 1;

      const latestNdr = ship.ndrEvents[0];
      if (latestNdr) {
        reasonCounts.set(latestNdr.reasonCode, (reasonCounts.get(latestNdr.reasonCode) ?? 0) + 1);
      }

      const earliestNdr = ship.ndrEvents[ship.ndrEvents.length - 1];
      let shipContacted = false;
      let earliestOutbound: Date | null = null;

      for (const conv of ship.conversations) {
        conversationsInitiated += 1;
        convStatusCounts.set(conv.status, (convStatusCounts.get(conv.status) ?? 0) + 1);
        if (
          conv.status === ConversationStatus.RESOLVED ||
          conv.status === ConversationStatus.CLOSED
        ) {
          conversationsResolved += 1;
          if (conv.resolvedAt) {
            const diffMin = (conv.resolvedAt.getTime() - conv.startedAt.getTime()) / 60_000;
            if (diffMin >= 0) resolutionDurationsMin.push(diffMin);
          }
        }

        const firstMsg = conv.messages[0];
        if (firstMsg) {
          shipContacted = true;
          if (!earliestOutbound || firstMsg.createdAt < earliestOutbound) {
            earliestOutbound = firstMsg.createdAt;
          }
        }

        if (conv.humanTakeovers.length > 0) {
          conversationsWithTakeover += 1;
          humanTakeoverCount += conv.humanTakeovers.length;
        }

        for (const r of conv.reminderJobs) {
          if (r.status === JobStatus.SCHEDULED || r.status === JobStatus.PROCESSING) {
            reminders.scheduled += 1;
          } else if (r.status === JobStatus.COMPLETED) {
            reminders.completed += 1;
          } else if (r.status === JobStatus.FAILED) {
            reminders.failed += 1;
          } else if (r.status === JobStatus.CANCELLED) {
            reminders.cancelled += 1;
          }
        }
      }

      if (shipContacted) {
        customersContacted += 1;
        if (earliestNdr && earliestOutbound) {
          const contactMin = (earliestOutbound.getTime() - earliestNdr.attemptedAt.getTime()) / 60_000;
          if (contactMin >= 0) firstContactDurationsMin.push(contactMin);
        }
      }

      let hasAddressSuccess = ship.status === ShipmentStatus.ADDRESS_UPDATED;
      let hasPrepaidSuccess = ship.status === ShipmentStatus.PREPAID_SWITCHED;
      let hasRescueOpSuccess = false;

      for (const op of ship.operations) {
        operationsByStatus[op.status] += 1;
        if (op.status === OperationStatus.SUCCEEDED) {
          if (op.operationType === ShipmentOperationType.UPDATE_ADDRESS) hasAddressSuccess = true;
          if (op.operationType === ShipmentOperationType.SWITCH_PAYMENT_MODE) hasPrepaidSuccess = true;
          if (
            op.operationType === ShipmentOperationType.SCHEDULE_REATTEMPT ||
            op.operationType === ShipmentOperationType.UPDATE_ADDRESS ||
            op.operationType === ShipmentOperationType.SWITCH_PAYMENT_MODE
          ) {
            hasRescueOpSuccess = true;
          }
        }
      }

      if (hasAddressSuccess) addressUpdatesCompleted += 1;
      if (hasPrepaidSuccess) prepaidSwitchesCompleted += 1;
      if (hasRescueOpSuccess || ship.status === ShipmentStatus.REATTEMPT_SCHEDULED) {
        shipmentsWithSucceededRescueOp += 1;
      }
    }

    const avg = (vals: number[]): number | null =>
      vals.length > 0
        ? Number((vals.reduce((sum, v) => sum + v, 0) / vals.length).toFixed(1))
        : null;

    return {
      totalNdrShipments,
      customersContacted,
      conversationsInitiated,
      conversationsResolved,
      reattemptsScheduled,
      addressUpdatesCompleted,
      prepaidSwitchesCompleted,
      rtoInitiated,
      rtoConfirmed,
      physicallyDelivered,
      rescueActionSuccessRatePercent:
        totalNdrShipments > 0
          ? Number(((shipmentsWithSucceededRescueOp / totalNdrShipments) * 100).toFixed(1))
          : null,
      verifiedDeliveryRatePercent: computeVerifiedDeliveryRatePercent(
        physicallyDelivered,
        totalNdrShipments,
        true
      ),
      averageTimeToResolutionMinutes: avg(resolutionDurationsMin),
      averageTimeToFirstContactMinutes: avg(firstContactDurationsMin),
      humanTakeoverCount,
      humanTakeoverRatePercent:
        conversationsInitiated > 0
          ? Number(((conversationsWithTakeover / conversationsInitiated) * 100).toFixed(1))
          : null,
      operationsByStatus,
      reminders,
      ndrReasonBreakdown: [...reasonCounts.entries()].map(([reasonCode, count]) => ({
        reasonCode,
        count,
      })),
      shipmentStatusBreakdown: [...shipmentStatusCounts.entries()].map(([status, count]) => ({
        status,
        count,
      })),
      conversationStatusBreakdown: [...convStatusCounts.entries()].map(([status, count]) => ({
        status,
        count,
      })),
      metricDefinitions: {
        ...METRIC_DEFINITIONS,
        rescueActionSuccessRatePercent:
          "Unique shipments with at least one TMS-verified rescue action (reattempt/address/prepaid) / totalNdrShipments * 100; null when 0 shipments.",
        averageTimeToResolutionMinutes:
          "Mean (resolvedAt - startedAt) in minutes for resolved/closed conversations; null when unavailable.",
        averageTimeToFirstContactMinutes:
          "Mean (firstOutboundMessage.createdAt - earliestNdr.attemptedAt) in minutes; null when unavailable.",
        humanTakeoverRatePercent:
          "(Conversations with >=1 HumanTakeover / conversationsInitiated) * 100; null when 0 conversations.",
      },
    };
  }

  async listBrandConfigs(brandIds: string[] | null): Promise<OpsBrandConfigItem[]> {
    const brands = await this.prisma.brand.findMany({
      where: {
        isActive: true,
        ...(brandIds ? { id: { in: brandIds } } : {}),
      },
      orderBy: { name: "asc" },
      include: {
        configs: {
          where: { isActive: true },
          orderBy: { version: "desc" },
          take: 1,
        },
      },
    });

    return brands.map((b) => {
      const cfg = b.configs[0];
      return {
        id: cfg?.id ?? `default_${b.id}`,
        brandId: b.id,
        brandCode: b.code,
        brandName: b.name,
        version: cfg?.version ?? 0,
        communicationTone: cfg?.communicationTone ?? "helpful_concise",
        supportedLanguages: cfg?.supportedLanguages ?? ["EN", "HI", "HINGLISH", "TA"],
        allowedActions: cfg?.allowedActions ?? [
          ShipmentOperationType.SCHEDULE_REATTEMPT,
          ShipmentOperationType.UPDATE_ADDRESS,
          ShipmentOperationType.SWITCH_PAYMENT_MODE,
          ShipmentOperationType.CONFIRM_RTO,
          ShipmentOperationType.OPT_OUT,
        ],
        maxReminders: cfg?.maxReminders ?? 1,
        isActive: cfg?.isActive ?? true,
        updatedAt: (cfg?.updatedAt ?? b.updatedAt).toISOString(),
      };
    });
  }

  async getBrandConfigDetail(
    brandIds: string[] | null,
    brandId: string
  ): Promise<OpsBrandConfigDetail | null> {
    if (brandIds && !brandIds.includes(brandId)) {
      return null;
    }

    const brand = await this.prisma.brand.findFirst({
      where: { id: brandId, isActive: true },
      include: {
        configs: { orderBy: { version: "desc" }, take: 20 },
        configAudits: { orderBy: { createdAt: "desc" }, take: 20 },
      },
    });

    if (!brand) {
      return null;
    }

    const toItem = (c: (typeof brand.configs)[number]): OpsBrandConfigItem => ({
      id: c.id,
      brandId: brand.id,
      brandCode: brand.code,
      brandName: brand.name,
      version: c.version,
      communicationTone: c.communicationTone,
      supportedLanguages: c.supportedLanguages,
      allowedActions: c.allowedActions,
      maxReminders: c.maxReminders,
      isActive: c.isActive,
      updatedAt: c.updatedAt.toISOString(),
    });

    const active = brand.configs.find((c) => c.isActive) ?? brand.configs[0];
    const activeConfig: OpsBrandConfigItem = active
      ? toItem(active)
      : {
          id: `default_${brand.id}`,
          brandId: brand.id,
          brandCode: brand.code,
          brandName: brand.name,
          version: 0,
          communicationTone: "helpful_concise",
          supportedLanguages: ["EN", "HI", "HINGLISH", "TA"],
          allowedActions: [
            ShipmentOperationType.SCHEDULE_REATTEMPT,
            ShipmentOperationType.UPDATE_ADDRESS,
            ShipmentOperationType.SWITCH_PAYMENT_MODE,
            ShipmentOperationType.CONFIRM_RTO,
            ShipmentOperationType.OPT_OUT,
          ],
          maxReminders: 1,
          isActive: true,
          updatedAt: brand.updatedAt.toISOString(),
        };

    return {
      brand: { id: brand.id, code: brand.code, name: brand.name },
      activeConfig,
      history: brand.configs.map(toItem),
      audits: brand.configAudits.map((a) => ({
        id: a.id,
        brandId: a.brandId,
        version: a.version,
        operatorId: a.operatorId,
        changedFields:
          a.changedFields && typeof a.changedFields === "object"
            ? (a.changedFields as Record<string, unknown>)
            : {},
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  async updateBrandConfig(
    brandIds: string[] | null,
    input: UpdateBrandConfigInput
  ): Promise<OpsBrandConfigDetail> {
    if (brandIds && !brandIds.includes(input.brandId)) {
      throw new AppError("Brand not found in your authorized scope.", 403, "BRAND_ACCESS_DENIED");
    }

    await this.prisma.$transaction(async (tx) => {
      const brand = await tx.brand.findFirst({
        where: { id: input.brandId, isActive: true },
        select: { id: true },
      });
      if (!brand) {
        throw new AppError("Brand not found.", 404, "BRAND_NOT_FOUND");
      }

      const currentActive = await tx.brandConfig.findFirst({
        where: { brandId: input.brandId, isActive: true },
        orderBy: { version: "desc" },
      });
      const latestAny = await tx.brandConfig.findFirst({
        where: { brandId: input.brandId },
        orderBy: { version: "desc" },
        select: { version: true },
      });

      const currentVersion = currentActive?.version ?? 0;
      if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
        throw new AppError(
          `Brand configuration conflict: expected version ${input.expectedVersion}, current version is ${currentVersion}.`,
          409,
          "CONFIG_VERSION_CONFLICT"
        );
      }

      const nextVersion = (latestAny?.version ?? 0) + 1;

      if (currentActive) {
        await tx.brandConfig.updateMany({
          where: { brandId: input.brandId, isActive: true },
          data: { isActive: false },
        });
      }

      const created = await tx.brandConfig.create({
        data: {
          brandId: input.brandId,
          version: nextVersion,
          communicationTone: input.communicationTone,
          supportedLanguages: input.supportedLanguages,
          allowedActions: input.allowedActions,
          maxReminders: input.maxReminders,
          isActive: true,
        },
      });

      const changedFields: Record<string, unknown> = {
        communicationTone: {
          from: currentActive?.communicationTone ?? null,
          to: input.communicationTone,
        },
        supportedLanguages: {
          from: currentActive?.supportedLanguages ?? null,
          to: input.supportedLanguages,
        },
        allowedActions: {
          from: currentActive?.allowedActions ?? null,
          to: input.allowedActions,
        },
        maxReminders: {
          from: currentActive?.maxReminders ?? null,
          to: input.maxReminders,
        },
      };

      await tx.brandConfigAudit.create({
        data: {
          brandId: input.brandId,
          brandConfigId: created.id,
          version: nextVersion,
          operatorId: input.operatorId,
          changedFields: sanitizeMetadata(changedFields) as Prisma.InputJsonValue,
        },
      });
    });

    const detail = await this.getBrandConfigDetail(brandIds, input.brandId);
    if (!detail) {
      throw new AppError("Failed to reload updated brand configuration.", 500, "INTERNAL_ERROR");
    }
    return detail;
  }
}
