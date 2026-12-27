import {
  ConversationChannel,
  ConversationStatus,
  HumanTakeoverStatus,
  LanguageCode,
  MessageDeliveryStatus,
  NdrProcessingStatus,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  type PrismaClient,
  ShipmentOperationType,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { AppError } from "../src/shared/appError";
import { AgentOrchestrator, type LlmProvider } from "../src/modules/agent";
import { PolicyService } from "../src/modules/safety";
import {
  computeVerifiedDeliveryRatePercent,
  isSuccessfulOutboundContactMessage,
  issueOpsSessionToken,
  METRIC_DEFINITIONS,
  type OpsAnalyticsFilters,
  type OpsAnalyticsResult,
  type OpsBrandConfigAuditItem,
  type OpsBrandConfigDetail,
  type OpsBrandConfigItem,
  type OpsBrandOption,
  type OpsConversationDetail,
  type OpsConversationListItem,
  type OpsOverviewMetrics,
  type OpsRepository,
  OpsService,
  type OpsShipmentDetail,
  type OpsShipmentFilters,
  type OpsShipmentListItem,
  type OpsTakeoverListItem,
  type OpsTimelineItem,
  type PaginatedResult,
  PrismaOpsRepository,
  type UpdateBrandConfigInput,
  verifyOpsSessionToken,
} from "../src/modules/ops";
import {
  type HumanTakeoverRecord,
  type HumanTakeoverRepository,
  HumanTakeoverService,
  type RequestTakeoverInput,
} from "../src/modules/takeover";

const TEST_OPS_SECRET = "test-ops-auth-secret-16-plus-chars";

class InMemoryOpsStore implements OpsRepository, HumanTakeoverRepository {
  public readonly brands: OpsBrandOption[] = [
    { id: "brand_a", code: "alpha", name: "Alpha Brand" },
    { id: "brand_b", code: "beta", name: "Beta Brand" },
  ];

  public readonly shipments: OpsShipmentDetail[] = [
    {
      id: "ship_a1",
      awb: "AWB-A-001",
      brandId: "brand_a",
      brandName: "Alpha Brand",
      paymentMode: PaymentMode.COD,
      codAmount: "799.00",
      status: ShipmentStatus.REATTEMPT_SCHEDULED,
      maskedPhone: "****4321",
      customerDisplayName: "Customer Alpha",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      isOptedOut: false,
      createdAt: "2026-12-22T08:00:00.000Z",
      updatedAt: "2026-12-22T10:00:00.000Z",
      ndrEvents: [
        {
          id: "ndr_a1_1",
          externalNdrId: "EXT_NDR_1",
          reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
          courierRemark: "Ringing no response",
          attemptNo: 1,
          attemptedAt: "2026-12-22T08:15:00.000Z",
          processingStatus: NdrProcessingStatus.RESOLVED,
        },
        {
          id: "ndr_a1_2",
          externalNdrId: "EXT_NDR_2",
          reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
          courierRemark: "Attempt 2",
          attemptNo: 2,
          attemptedAt: "2026-12-22T09:00:00.000Z",
          processingStatus: NdrProcessingStatus.RESOLVED,
        },
      ],
      operations: [
        {
          id: "op_1",
          operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
          status: OperationStatus.SUCCEEDED,
          idempotencyKey: "idem_1",
          attemptCount: 1,
          lastErrorCode: null,
          lastErrorMessage: null,
          startedAt: "2026-12-22T09:30:00.000Z",
          completedAt: "2026-12-22T09:30:02.000Z",
          createdAt: "2026-12-22T09:30:00.000Z",
        },
      ],
      latestConversation: {
        id: "conv_a1",
        brandId: "brand_a",
        brandName: "Alpha Brand",
        shipmentId: "ship_a1",
        awb: "AWB-A-001",
        ndrEventId: "ndr_a1_2",
        channel: ConversationChannel.WHATSAPP,
        status: ConversationStatus.HUMAN_TAKEOVER,
        currentState: "ESCALATED",
        detectedLanguage: LanguageCode.EN,
        isAiPaused: true,
        isOptedOut: false,
        hasActiveTakeover: true,
        startedAt: "2026-12-22T09:05:00.000Z",
        lastActivityAt: "2026-12-22T09:40:00.000Z",
        resolvedAt: null,
        state: null,
        messages: [
          {
            id: "m_1",
            sequenceNo: 1,
            senderType: "AI_AGENT",
            content: "Hi, when can we reattempt your order?",
            language: LanguageCode.EN,
            createdAt: "2026-12-22T09:05:00.000Z",
          },
          {
            id: "m_2",
            sequenceNo: 2,
            senderType: "CUSTOMER",
            content: "Please connect me to a human",
            language: LanguageCode.EN,
            createdAt: "2026-12-22T09:10:00.000Z",
          },
        ],
      },
      takeovers: [],
      timeline: [
        {
          id: "tl_1",
          brandId: "brand_a",
          brandName: "Alpha Brand",
          shipmentId: "ship_a1",
          awb: "AWB-A-001",
          ndrEventId: "ndr_a1_1",
          conversationId: "conv_a1",
          operationId: null,
          eventType: "NDR_DETECTED",
          description: "NDR attempt 1 detected.",
          actorType: TimelineActorType.SYSTEM,
          actorId: null,
          metadata: null,
          occurredAt: "2026-12-22T08:15:00.000Z",
        },
      ],
    },
    {
      id: "ship_b1",
      awb: "AWB-B-001",
      brandId: "brand_b",
      brandName: "Beta Brand",
      paymentMode: PaymentMode.PREPAID,
      codAmount: null,
      status: ShipmentStatus.NDR_OPEN,
      maskedPhone: "****9999",
      customerDisplayName: "Customer Beta",
      city: "Mumbai",
      state: "Maharashtra",
      pincode: "400001",
      isOptedOut: false,
      createdAt: "2026-12-22T07:00:00.000Z",
      updatedAt: "2026-12-22T08:00:00.000Z",
      ndrEvents: [
        {
          id: "ndr_b1",
          externalNdrId: "EXT_NDR_B1",
          reasonCode: NdrReasonCode.ADDRESS_ISSUE,
          courierRemark: "Incomplete landmark",
          attemptNo: 1,
          attemptedAt: "2026-12-22T07:30:00.000Z",
          processingStatus: NdrProcessingStatus.PENDING,
        },
      ],
      operations: [],
      latestConversation: null,
      takeovers: [],
      timeline: [],
    },
  ];

  public readonly takeovers: HumanTakeoverRecord[] = [
    {
      id: "to_a1",
      brandId: "brand_a",
      shipmentId: "ship_a1",
      conversationId: "conv_a1",
      operatorRef: null,
      reason: "Customer requested human supervisor",
      status: HumanTakeoverStatus.REQUESTED,
      resolutionNotes: null,
      startedAt: new Date("2026-12-22T09:10:00.000Z"),
      endedAt: null,
    },
  ];

  public readonly brandConfigHistory: OpsBrandConfigItem[] = [
    {
      id: "cfg_a_1",
      brandId: "brand_a",
      brandCode: "alpha",
      brandName: "Alpha Brand",
      version: 1,
      communicationTone: "helpful_concise",
      supportedLanguages: [LanguageCode.EN, LanguageCode.HI],
      allowedActions: [
        ShipmentOperationType.SCHEDULE_REATTEMPT,
        ShipmentOperationType.UPDATE_ADDRESS,
        ShipmentOperationType.OPT_OUT,
      ],
      maxReminders: 1,
      isActive: true,
      updatedAt: "2026-12-22T08:00:00.000Z",
    },
    {
      id: "cfg_b_1",
      brandId: "brand_b",
      brandCode: "beta",
      brandName: "Beta Brand",
      version: 1,
      communicationTone: "helpful_concise",
      supportedLanguages: [LanguageCode.EN],
      allowedActions: [ShipmentOperationType.SCHEDULE_REATTEMPT, ShipmentOperationType.OPT_OUT],
      maxReminders: 1,
      isActive: true,
      updatedAt: "2026-12-22T08:00:00.000Z",
    },
  ];

  public readonly brandConfigAudits: OpsBrandConfigAuditItem[] = [];

  private inScope(brandId: string, brandIds: string[] | null): boolean {
    return brandIds === null || brandIds.includes(brandId);
  }

  async listAuthorizedBrands(brandIds: string[] | null): Promise<OpsBrandOption[]> {
    return this.brands.filter((b) => this.inScope(b.id, brandIds));
  }

  async getOverviewMetrics(brandIds: string[] | null): Promise<OpsOverviewMetrics> {
    const scoped = this.shipments.filter((s) => this.inScope(s.brandId, brandIds));
    const reattempts = scoped.filter((s) => s.status === ShipmentStatus.REATTEMPT_SCHEDULED).length;
    const delivered = scoped.filter((s) => s.status === ShipmentStatus.DELIVERED).length;
    const activeTakeovers = this.takeovers.filter(
      (t) =>
        this.inScope(t.brandId, brandIds) &&
        (t.status === HumanTakeoverStatus.REQUESTED ||
          t.status === HumanTakeoverStatus.IN_PROGRESS ||
          t.status === HumanTakeoverStatus.ASSIGNED ||
          t.status === HumanTakeoverStatus.ACTIVE)
    ).length;

    return {
      totalNdrShipments: scoped.length,
      customersContacted: scoped.filter((s) => Boolean(s.latestConversation)).length,
      resolvedConversations: scoped.filter(
        (s) =>
          s.latestConversation?.status === ConversationStatus.RESOLVED ||
          s.latestConversation?.status === ConversationStatus.CLOSED
      ).length,
      reattemptsScheduled: reattempts,
      addressUpdated: 0,
      prepaidSwitched: 0,
      physicallyDelivered: delivered,
      rtoInitiatedOrConfirmed: 0,
      optedOutCustomers: 0,
      pendingHumanTakeovers: activeTakeovers,
      failedOrUnknownOperations: 0,
      verifiedActionRatePercent:
        scoped.length > 0 ? Number(((reattempts / scoped.length) * 100).toFixed(1)) : 0,
      verifiedDeliveryRatePercent: computeVerifiedDeliveryRatePercent(delivered, scoped.length, true),
      rescueOutcomesPendingVerification: reattempts,
      metricDefinitions: METRIC_DEFINITIONS,
    };
  }

  async listShipments(filters: OpsShipmentFilters): Promise<PaginatedResult<OpsShipmentListItem>> {
    let filtered = this.shipments.filter((s) => this.inScope(s.brandId, filters.brandIds));
    if (filters.search) {
      const q = filters.search.toLowerCase();
      filtered = filtered.filter((s) => s.awb.toLowerCase().includes(q));
    }
    if (filters.reasonCode) {
      filtered = filtered.filter((s) =>
        s.ndrEvents.some((e) => e.reasonCode === filters.reasonCode)
      );
    }
    if (filters.shipmentStatus) {
      filtered = filtered.filter((s) => s.status === filters.shipmentStatus);
    }

    const total = filtered.length;
    const start = (filters.page - 1) * filters.pageSize;
    const sliced = filtered.slice(start, start + filters.pageSize);

    return {
      items: sliced.map((s) => ({
        id: s.id,
        awb: s.awb,
        brandId: s.brandId,
        brandName: s.brandName,
        paymentMode: s.paymentMode,
        codAmount: s.codAmount,
        shipmentStatus: s.status,
        maskedPhone: s.maskedPhone,
        city: s.city,
        pincode: s.pincode,
        latestNdrReason: s.ndrEvents[s.ndrEvents.length - 1]?.reasonCode ?? null,
        latestAttemptNo: s.ndrEvents[s.ndrEvents.length - 1]?.attemptNo ?? null,
        latestAttemptAt: s.ndrEvents[s.ndrEvents.length - 1]?.attemptedAt ?? null,
        latestConversationId: s.latestConversation?.id ?? null,
        latestConversationStatus: s.latestConversation?.status ?? null,
        hasActiveTakeover: this.takeovers.some(
          (t) => t.shipmentId === s.id && t.status !== HumanTakeoverStatus.RESOLVED
        ),
        isOptedOut: s.isOptedOut,
        updatedAt: s.updatedAt,
      })),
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
    const s = this.shipments.find((item) => item.id === shipmentId && this.inScope(item.brandId, brandIds));
    return s ?? null;
  }

  async getShipmentTimeline(
    brandIds: string[] | null,
    shipmentId: string
  ): Promise<OpsTimelineItem[] | null> {
    const s = await this.getShipmentDetail(brandIds, shipmentId);
    return s ? s.timeline : null;
  }

  async listConversations(params: {
    brandIds: string[] | null;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsConversationListItem>> {
    const convs = this.shipments
      .filter((s) => this.inScope(s.brandId, params.brandIds) && s.latestConversation)
      .map((s) => {
        const c = s.latestConversation!;
        return {
          id: c.id,
          brandId: c.brandId,
          brandName: c.brandName,
          shipmentId: c.shipmentId,
          awb: c.awb,
          status: c.status,
          detectedLanguage: c.detectedLanguage,
          isAiPaused: c.isAiPaused,
          isOptedOut: c.isOptedOut,
          hasActiveTakeover: c.hasActiveTakeover,
          currentState: c.currentState,
          messageCount: c.messages.length,
          lastActivityAt: c.lastActivityAt,
        };
      });
    return {
      items: convs,
      page: params.page,
      pageSize: params.pageSize,
      total: convs.length,
      totalPages: 1,
    };
  }

  async getConversationDetail(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<OpsConversationDetail | null> {
    const s = this.shipments.find(
      (item) =>
        this.inScope(item.brandId, brandIds) && item.latestConversation?.id === conversationId
    );
    return s?.latestConversation ?? null;
  }

  async listTakeovers(params: {
    brandIds: string[] | null;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTakeoverListItem>> {
    const items = this.takeovers
      .filter((t) => this.inScope(t.brandId, params.brandIds))
      .map((t) => {
        const s = this.shipments.find((sh) => sh.id === t.shipmentId)!;
        return {
          id: t.id,
          brandId: t.brandId,
          brandName: s.brandName,
          shipmentId: t.shipmentId,
          awb: s.awb,
          conversationId: t.conversationId,
          conversationStatus: s.latestConversation!.status,
          isAiPaused: s.latestConversation!.isAiPaused,
          reason: t.reason,
          status: t.status,
          operatorRef: t.operatorRef,
          resolutionNotes: t.resolutionNotes,
          startedAt: t.startedAt.toISOString(),
          endedAt: t.endedAt ? t.endedAt.toISOString() : null,
          lastActivityAt: s.latestConversation!.lastActivityAt,
        };
      });
    return {
      items,
      page: params.page,
      pageSize: params.pageSize,
      total: items.length,
      totalPages: 1,
    };
  }

  async findTakeoverBrand(brandIds: string[] | null, takeoverId: string) {
    const t = this.takeovers.find((item) => item.id === takeoverId && this.inScope(item.brandId, brandIds));
    return t ? { id: t.id, brandId: t.brandId, conversationId: t.conversationId } : null;
  }

  async findConversationBrand(brandIds: string[] | null, conversationId: string) {
    const s = this.shipments.find(
      (item) =>
        this.inScope(item.brandId, brandIds) && item.latestConversation?.id === conversationId
    );
    return s ? { id: conversationId, brandId: s.brandId } : null;
  }

  async listGlobalTimeline(params: {
    brandIds: string[] | null;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTimelineItem>> {
    const items = this.shipments
      .filter((s) => this.inScope(s.brandId, params.brandIds))
      .flatMap((s) => s.timeline);
    return {
      items,
      page: params.page,
      pageSize: params.pageSize,
      total: items.length,
      totalPages: 1,
    };
  }

  async getAnalytics(filters: OpsAnalyticsFilters): Promise<OpsAnalyticsResult> {
    const matched = this.shipments.filter((s) => {
      if (!this.inScope(s.brandId, filters.brandIds)) return false;
      if (filters.shipmentStatus && s.status !== filters.shipmentStatus) return false;
      if (filters.reasonCode && !s.ndrEvents.some((e) => e.reasonCode === filters.reasonCode)) {
        return false;
      }
      if (filters.dateFrom || filters.dateTo) {
        const hasInRange = s.ndrEvents.some((e) => {
          const ts = new Date(e.attemptedAt).getTime();
          if (filters.dateFrom && ts < filters.dateFrom.getTime()) return false;
          if (filters.dateTo && ts > filters.dateTo.getTime()) return false;
          return true;
        });
        if (!hasInRange) return false;
      }
      if (
        filters.conversationStatus &&
        s.latestConversation?.status !== filters.conversationStatus
      ) {
        return false;
      }
      if (
        filters.operationStatus &&
        !s.operations.some((op) => op.status === filters.operationStatus)
      ) {
        return false;
      }
      return true;
    });

    const total = matched.length;
    const reattempts = matched.filter((s) => s.status === ShipmentStatus.REATTEMPT_SCHEDULED).length;
    const delivered = matched.filter((s) => s.status === ShipmentStatus.DELIVERED).length;
    const contacted = matched.filter((s) => Boolean(s.latestConversation)).length;
    const convInit = contacted;
    const convResolved = matched.filter(
      (s) =>
        s.latestConversation?.status === ConversationStatus.RESOLVED ||
        s.latestConversation?.status === ConversationStatus.CLOSED
    ).length;

    const opsByStatus: Record<OperationStatus, number> = {
      PENDING: 0,
      IN_PROGRESS: 0,
      SUCCEEDED: 0,
      FAILED: 0,
      UNKNOWN: 0,
    };
    let succeededRescueShipments = 0;
    for (const s of matched) {
      let hasSuccess = s.status === ShipmentStatus.REATTEMPT_SCHEDULED;
      for (const op of s.operations) {
        opsByStatus[op.status] += 1;
        if (op.status === OperationStatus.SUCCEEDED) {
          hasSuccess = true;
        }
      }
      if (hasSuccess) succeededRescueShipments += 1;
    }

    return {
      totalNdrShipments: total,
      customersContacted: contacted,
      conversationsInitiated: convInit,
      conversationsResolved: convResolved,
      reattemptsScheduled: reattempts,
      addressUpdatesCompleted: 0,
      prepaidSwitchesCompleted: 0,
      rtoInitiated: 0,
      rtoConfirmed: 0,
      physicallyDelivered: delivered,
      rescueActionSuccessRatePercent:
        total > 0 ? Number(((succeededRescueShipments / total) * 100).toFixed(1)) : null,
      verifiedDeliveryRatePercent: computeVerifiedDeliveryRatePercent(delivered, total, true),
      averageTimeToResolutionMinutes: null,
      averageTimeToFirstContactMinutes: null,
      humanTakeoverCount: this.takeovers.filter((t) =>
        matched.some((s) => s.id === t.shipmentId)
      ).length,
      humanTakeoverRatePercent:
        convInit > 0
          ? Number(
              (
                (matched.filter((s) => s.latestConversation?.hasActiveTakeover).length / convInit) *
                100
              ).toFixed(1)
            )
          : null,
      operationsByStatus: opsByStatus,
      reminders: { scheduled: 0, completed: 0, failed: 0, cancelled: 0 },
      ndrReasonBreakdown: [],
      shipmentStatusBreakdown: [],
      conversationStatusBreakdown: [],
      metricDefinitions: METRIC_DEFINITIONS,
    };
  }

  async listBrandConfigs(brandIds: string[] | null): Promise<OpsBrandConfigItem[]> {
    return this.brandConfigHistory.filter((c) => c.isActive && this.inScope(c.brandId, brandIds));
  }

  async getBrandConfigDetail(
    brandIds: string[] | null,
    brandId: string
  ): Promise<OpsBrandConfigDetail | null> {
    if (!this.inScope(brandId, brandIds)) return null;
    const brand = this.brands.find((b) => b.id === brandId);
    if (!brand) return null;
    const history = this.brandConfigHistory
      .filter((c) => c.brandId === brandId)
      .sort((a, b) => b.version - a.version);
    const activeConfig = history.find((c) => c.isActive) ?? history[0]!;
    const audits = this.brandConfigAudits
      .filter((a) => a.brandId === brandId)
      .sort((a, b) => b.version - a.version);
    return { brand, activeConfig, history, audits };
  }

  async updateBrandConfig(
    brandIds: string[] | null,
    input: UpdateBrandConfigInput
  ): Promise<OpsBrandConfigDetail> {
    if (!this.inScope(input.brandId, brandIds)) {
      throw new AppError("Brand not found in scope.", 403, "BRAND_ACCESS_DENIED");
    }
    const brand = this.brands.find((b) => b.id === input.brandId)!;
    const currentActive = this.brandConfigHistory.find(
      (c) => c.brandId === input.brandId && c.isActive
    )!;
    if (input.expectedVersion !== undefined && input.expectedVersion !== currentActive.version) {
      throw new AppError("Version conflict", 409, "CONFIG_VERSION_CONFLICT");
    }
    currentActive.isActive = false;
    const nextVersion = currentActive.version + 1;
    const nextItem: OpsBrandConfigItem = {
      id: `cfg_${input.brandId}_${nextVersion}`,
      brandId: input.brandId,
      brandCode: brand.code,
      brandName: brand.name,
      version: nextVersion,
      communicationTone: input.communicationTone,
      supportedLanguages: input.supportedLanguages,
      allowedActions: input.allowedActions,
      maxReminders: input.maxReminders,
      isActive: true,
      updatedAt: new Date().toISOString(),
    };
    this.brandConfigHistory.push(nextItem);
    this.brandConfigAudits.push({
      id: `audit_${this.brandConfigAudits.length + 1}`,
      brandId: input.brandId,
      version: nextVersion,
      operatorId: input.operatorId,
      changedFields: { communicationTone: { from: currentActive.communicationTone, to: input.communicationTone } },
      createdAt: new Date().toISOString(),
    });
    return (await this.getBrandConfigDetail(brandIds, input.brandId))!;
  }

  // HumanTakeoverRepository
  async findActiveByConversation(brandId: string, conversationId: string) {
    return (
      this.takeovers.find(
        (t) =>
          t.brandId === brandId &&
          t.conversationId === conversationId &&
          (t.status === HumanTakeoverStatus.REQUESTED ||
            t.status === HumanTakeoverStatus.IN_PROGRESS ||
            t.status === HumanTakeoverStatus.ASSIGNED ||
            t.status === HumanTakeoverStatus.ACTIVE)
      ) ?? null
    );
  }

  async findById(brandId: string, takeoverId: string) {
    return this.takeovers.find((t) => t.brandId === brandId && t.id === takeoverId) ?? null;
  }

  async listByConversation(brandId: string, conversationId: string) {
    return this.takeovers.filter(
      (t) => t.brandId === brandId && t.conversationId === conversationId
    );
  }

  async createTakeoverAndPauseAi(_input: RequestTakeoverInput): Promise<HumanTakeoverRecord> {
    throw new Error("Not needed in ops read/resolve test");
  }

  async updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord> {
    const t = this.takeovers.find((x) => x.id === params.takeoverId && x.brandId === params.brandId)!;
    t.status = params.status;
    if (params.operatorRef !== undefined) t.operatorRef = params.operatorRef;
    if (params.resolutionNotes !== undefined) t.resolutionNotes = params.resolutionNotes;
    if (params.endedAt !== undefined) t.endedAt = params.endedAt;
    return t;
  }

  async resumeConversationAutomation(params: { brandId: string; conversationId: string }) {
    const s = this.shipments.find(
      (x) => x.brandId === params.brandId && x.latestConversation?.id === params.conversationId
    )!;
    s.latestConversation!.isAiPaused = false;
    s.latestConversation!.status = ConversationStatus.AWAITING_CUSTOMER;
    return {
      conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
      isAiPaused: false,
    };
  }

  async getConversationSafetyState(brandId: string, conversationId: string) {
    const s = this.shipments.find(
      (x) => x.brandId === brandId && x.latestConversation?.id === conversationId
    );
    if (!s?.latestConversation) return null;
    return {
      id: s.latestConversation.id,
      shipmentId: s.id,
      ndrEventId: s.latestConversation.ndrEventId,
      status: s.latestConversation.status,
      isAiPaused: s.latestConversation.isAiPaused,
    };
  }
}

describe("Phase 10: Operations Console Backend API & Authorization", () => {
  it("authenticates configured production OPS_ACCESS_CODE, fails closed when missing, rejects invalid codes (401), and blocks dev tokens in production", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));

    // 1. Missing OPS_ACCESS_CODE in production -> 503 OPS_AUTH_UNCONFIGURED
    const unconfiguredProdApp = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "production",
      },
    });
    const unconfiguredRes = await request(unconfiguredProdApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "ops-1", accessCode: "12341234" });
    expect(unconfiguredRes.status).toBe(503);
    expect(unconfiguredRes.body.error.code).toBe("OPS_AUTH_UNCONFIGURED");

    // 2. Configured production OPS_ACCESS_CODE -> 401 on wrong code, 200 on valid code
    const prodApp = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        opsAccessCode: "prod-private-operator-code-99",
        nodeEnv: "production",
      },
    });

    const badLoginRes = await request(prodApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "ops-1", accessCode: "wrong-code" });
    expect(badLoginRes.status).toBe(401);
    expect(badLoginRes.body.error.code).toBe("INVALID_CREDENTIALS");

    const prodLoginRes = await request(prodApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "ops-1", accessCode: "prod-private-operator-code-99" });
    expect(prodLoginRes.status).toBe(200);
    expect(prodLoginRes.body.data.token).toBeTruthy();
    expect(JSON.stringify(prodLoginRes.body)).not.toContain("prod-private-operator-code-99");

    const overviewRes = await request(prodApp)
      .get("/api/ops/overview")
      .set("Authorization", `Bearer ${prodLoginRes.body.data.token}`);
    expect(overviewRes.status).toBe(200);

    const unauthRes = await request(prodApp).get("/api/ops/overview");
    expect(unauthRes.status).toBe(401);

    // 3. Dev session token cannot be replayed against production
    const devToken = issueOpsSessionToken(
      {
        operatorId: "op_dev",
        displayName: "Dev User",
        allowedBrandIds: ["*"],
        isDevSession: true,
      },
      TEST_OPS_SECRET
    );
    const replayRes = await request(prodApp)
      .get("/api/ops/overview")
      .set("Authorization", `Bearer ${devToken}`);
    expect(replayRes.status).toBe(403);
    expect(replayRes.body.error.code).toBe("DEV_SESSION_FORBIDDEN");
  });

  it("rejects missing/invalid credentials, client-supplied allowedBrandIds, expired/tampered tokens, and cross-brand access", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));
    const app = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
        operatorDirectory: [
          {
            operatorId: "op_beta",
            displayName: "Beta Operator",
            allowedBrandIds: ["brand_b"],
            devAccessCode: "beta-dev-secret-123",
          },
        ],
      },
    });

    // Missing credentials rejected
    const missingCreds = await request(app)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_beta" });
    expect(missingCreds.status).toBe(401);

    // Unknown operator rejected
    const unknownOp = await request(app)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_unknown", accessCode: "beta-dev-secret-123" });
    expect(unknownOp.status).toBe(401);

    // Client-supplied allowedBrandIds explicitly rejected
    const clientScopeAttempt = await request(app)
      .post("/api/ops/auth/login")
      .send({
        operatorId: "op_beta",
        accessCode: "beta-dev-secret-123",
        allowedBrandIds: ["*"],
      });
    expect(clientScopeAttempt.status).toBe(400);
    expect(clientScopeAttempt.body.error.code).toBe("CLIENT_BRAND_SCOPE_FORBIDDEN");

    // Valid dev login binds server-side brand scope ["brand_b"]
    const betaLogin = await request(app)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_beta", accessCode: "beta-dev-secret-123" });
    expect(betaLogin.status).toBe(200);
    expect(betaLogin.body.data.operator.allowedBrandIds).toEqual(["brand_b"]);
    expect(betaLogin.body.data.operator.isDevSession).toBe(true);
    const betaToken = betaLogin.body.data.token as string;

    // Cross-brand shipment, conversation, takeover assign/resolve, and automation resume rejected
    const crossShipment = await request(app)
      .get("/api/ops/shipments/ship_a1")
      .set("Authorization", `Bearer ${betaToken}`);
    expect(crossShipment.status).toBe(404);

    const crossConv = await request(app)
      .get("/api/ops/conversations/conv_a1")
      .set("Authorization", `Bearer ${betaToken}`);
    expect(crossConv.status).toBe(404);

    const crossAssign = await request(app)
      .post("/api/ops/takeovers/to_a1/assign")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({});
    expect(crossAssign.status).toBe(404);

    const crossResolve = await request(app)
      .post("/api/ops/takeovers/to_a1/resolve")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({});
    expect(crossResolve.status).toBe(404);

    const crossResume = await request(app)
      .post("/api/ops/conversations/conv_a1/resume")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({});
    expect(crossResume.status).toBe(404);

    // Tampered token rejected
    const tampered = `${betaToken.slice(0, -1)}${betaToken.endsWith("a") ? "b" : "a"}`;
    const tamperedRes = await request(app)
      .get("/api/ops/overview")
      .set("Authorization", `Bearer ${tampered}`);
    expect(tamperedRes.status).toBe(401);

    // Expired token rejected
    const expiredToken = issueOpsSessionToken(
      {
        operatorId: "op_beta",
        displayName: "Beta Operator",
        allowedBrandIds: ["brand_b"],
        isDevSession: true,
        ttlSeconds: -10,
      },
      TEST_OPS_SECRET
    );
    const expiredRes = await request(app)
      .get("/api/ops/overview")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe("OPS_TOKEN_EXPIRED");
  });

  it("enforces tenant/brand isolation from verified operator tokens", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));
    const app = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
      },
    });

    const brandAToken = issueOpsSessionToken(
      {
        operatorId: "op_alpha",
        displayName: "Alpha Operator",
        allowedBrandIds: ["brand_a"],
        isDevSession: true,
      },
      TEST_OPS_SECRET
    );
    expect(verifyOpsSessionToken(brandAToken, TEST_OPS_SECRET).operatorId).toBe("op_alpha");

    // Overview counts unique shipments in brand_a only (ship_a1 has 2 NDRs -> still counted once)
    const overviewRes = await request(app)
      .get("/api/ops/overview")
      .set("Authorization", `Bearer ${brandAToken}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data.metrics.totalNdrShipments).toBe(1);
    expect(overviewRes.body.data.metrics.reattemptsScheduled).toBe(1);
    expect(overviewRes.body.data.metrics.physicallyDelivered).toBe(0);
    expect(overviewRes.body.data.metrics.verifiedDeliveryRatePercent).toBe(0);

    // Cross-brand query rejected with 403
    const crossBrandRes = await request(app)
      .get("/api/ops/shipments?brandId=brand_b")
      .set("Authorization", `Bearer ${brandAToken}`);
    expect(crossBrandRes.status).toBe(403);
    expect(crossBrandRes.body.error.code).toBe("BRAND_ACCESS_DENIED");

    // Cross-brand shipment detail rejected with 404
    const crossDetailRes = await request(app)
      .get("/api/ops/shipments/ship_b1")
      .set("Authorization", `Bearer ${brandAToken}`);
    expect(crossDetailRes.status).toBe(404);
  });

  it("supports shipment search/filter/pagination, masked PII, and human takeover lifecycle with explicit resume", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));
    const app = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        opsAccessCode: "ops-secret-code-123",
        nodeEnv: "test",
      },
    });

    const badLogin = await request(app)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_1", accessCode: "wrong" });
    expect(badLogin.status).toBe(401);

    const loginRes = await request(app)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_1", accessCode: "ops-secret-code-123" });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.data.token as string;

    // Search shipments
    const listRes = await request(app)
      .get("/api/ops/shipments?search=AWB-A&page=1&pageSize=10")
      .set("Authorization", `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0].maskedPhone).toBe("****4321");

    // Invalid filter rejected cleanly
    const badFilter = await request(app)
      .get("/api/ops/shipments?shipmentStatus=NOT_A_STATUS")
      .set("Authorization", `Bearer ${token}`);
    expect(badFilter.status).toBe(400);

    // Cannot resume automation while takeover is still REQUESTED
    const earlyResume = await request(app)
      .post("/api/ops/conversations/conv_a1/resume")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(earlyResume.status).toBe(409);

    // Assign takeover -> IN_PROGRESS
    const assignRes = await request(app)
      .post("/api/ops/takeovers/to_a1/assign")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(assignRes.status).toBe(200);
    expect(assignRes.body.data.takeover.status).toBe("IN_PROGRESS");

    // Resolve takeover -> AI remains paused
    const resolveRes = await request(app)
      .post("/api/ops/takeovers/to_a1/resolve")
      .set("Authorization", `Bearer ${token}`)
      .send({ resolutionNotes: "Confirmed with customer over call" });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.takeover.status).toBe("RESOLVED");
    expect(store.shipments[0]!.latestConversation!.isAiPaused).toBe(true);

    // Explicit resume succeeds
    const resumeRes = await request(app)
      .post("/api/ops/conversations/conv_a1/resume")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.isAiPaused).toBe(false);
  });

  it("computes accurate unique-shipment analytics, IST date boundaries, zero denominators, and pending/UNKNOWN exclusion", async () => {
    const store = new InMemoryOpsStore();
    // Add a pending/UNKNOWN operation on ship_b1 — must NOT count as rescue success
    store.shipments[1]!.operations.push(
      {
        id: "op_pending",
        operationType: ShipmentOperationType.UPDATE_ADDRESS,
        status: OperationStatus.PENDING,
        idempotencyKey: "idem_p",
        attemptCount: 1,
        lastErrorCode: null,
        lastErrorMessage: null,
        startedAt: null,
        completedAt: null,
        createdAt: "2026-12-22T08:00:00.000Z",
      },
      {
        id: "op_unknown",
        operationType: ShipmentOperationType.UPDATE_ADDRESS,
        status: OperationStatus.UNKNOWN,
        idempotencyKey: "idem_u",
        attemptCount: 1,
        lastErrorCode: "TIMEOUT",
        lastErrorMessage: "Lost response",
        startedAt: null,
        completedAt: null,
        createdAt: "2026-12-22T08:05:00.000Z",
      }
    );

    const opsService = new OpsService(store, new HumanTakeoverService(store));
    const app = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
      },
    });
    const allToken = issueOpsSessionToken(
      {
        operatorId: "op_admin",
        displayName: "Admin",
        allowedBrandIds: ["*"],
        isDevSession: true,
      },
      TEST_OPS_SECRET
    );

    // Full dataset: 2 unique shipments (even though ship_a1 has 2 NDR events)
    const res = await request(app)
      .get("/api/ops/analytics?dateFrom=2026-12-22&dateTo=2026-12-22")
      .set("Authorization", `Bearer ${allToken}`);
    expect(res.status).toBe(200);
    const { analytics } = res.body.data;
    expect(analytics.totalNdrShipments).toBe(2);
    expect(analytics.reattemptsScheduled).toBe(1);
    expect(analytics.physicallyDelivered).toBe(0);
    expect(analytics.verifiedDeliveryRatePercent).toBe(0);
    // Only 1 of 2 shipments has a SUCCEEDED rescue op (PENDING/UNKNOWN on ship_b1 excluded)
    expect(analytics.rescueActionSuccessRatePercent).toBe(50);
    expect(analytics.operationsByStatus.PENDING).toBe(1);
    expect(analytics.operationsByStatus.UNKNOWN).toBe(1);
    expect(analytics.operationsByStatus.SUCCEEDED).toBe(1);

    // Out-of-range IST date -> 0 shipments, safe null rates (zero denominator)
    const emptyRes = await request(app)
      .get("/api/ops/analytics?dateFrom=2026-12-25&dateTo=2026-12-26")
      .set("Authorization", `Bearer ${allToken}`);
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.data.analytics.totalNdrShipments).toBe(0);
    expect(emptyRes.body.data.analytics.rescueActionSuccessRatePercent).toBeNull();
    expect(emptyRes.body.data.analytics.verifiedDeliveryRatePercent).toBeNull();
    expect(emptyRes.body.data.analytics.humanTakeoverRatePercent).toBeNull();
  });

  it("manages versioned BrandConfig with audit trail, concurrency conflict detection, prohibited-tone rejection, and brand isolation", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));
    const app = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
        operatorDirectory: [
          {
            operatorId: "op_alpha",
            displayName: "Alpha Lead",
            allowedBrandIds: ["brand_a"],
          },
        ],
      },
    });

    const alphaToken = issueOpsSessionToken(
      {
        operatorId: "op_alpha",
        displayName: "Alpha Lead",
        allowedBrandIds: ["brand_a"],
        isDevSession: true,
      },
      TEST_OPS_SECRET
    );

    // Cross-brand config read/write rejected
    const crossRead = await request(app)
      .get("/api/ops/brand-configs/brand_b")
      .set("Authorization", `Bearer ${alphaToken}`);
    expect(crossRead.status).toBe(403);

    const crossWrite = await request(app)
      .put("/api/ops/brand-configs/brand_b")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({
        expectedVersion: 1,
        communicationTone: "helpful_concise",
        supportedLanguages: ["EN"],
        allowedActions: ["SCHEDULE_REATTEMPT", "OPT_OUT"],
        maxReminders: 1,
      });
    expect(crossWrite.status).toBe(403);

    // Prohibited tone (refund/discount) rejected
    const badTone = await request(app)
      .put("/api/ops/brand-configs/brand_a")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({
        expectedVersion: 1,
        communicationTone: "offer 20% discount or refund",
        supportedLanguages: ["EN"],
        allowedActions: ["SCHEDULE_REATTEMPT", "OPT_OUT"],
        maxReminders: 1,
      });
    expect(badTone.status).toBe(400);

    // Invalid language rejected
    const badLang = await request(app)
      .put("/api/ops/brand-configs/brand_a")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({
        expectedVersion: 1,
        communicationTone: "helpful_concise",
        supportedLanguages: ["FRENCH"],
        allowedActions: ["SCHEDULE_REATTEMPT", "OPT_OUT"],
        maxReminders: 1,
      });
    expect(badLang.status).toBe(400);

    // Valid update creates v2, preserves v1, and writes BrandConfigAudit
    const updateRes = await request(app)
      .put("/api/ops/brand-configs/brand_a")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({
        expectedVersion: 1,
        communicationTone: "warm_empathetic",
        supportedLanguages: ["EN", "HINGLISH"],
        allowedActions: ["SCHEDULE_REATTEMPT", "OPT_OUT"],
        maxReminders: 0,
      });
    expect(updateRes.status).toBe(200);
    const detail = updateRes.body.data.detail;
    expect(detail.activeConfig.version).toBe(2);
    expect(detail.history).toHaveLength(2);
    expect(detail.audits).toHaveLength(1);
    expect(detail.audits[0].operatorId).toBe("op_alpha");

    // Stale expectedVersion (1) triggers 409 conflict
    const staleUpdate = await request(app)
      .put("/api/ops/brand-configs/brand_a")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({
        expectedVersion: 1,
        communicationTone: "direct_clear",
        supportedLanguages: ["EN"],
        allowedActions: ["SCHEDULE_REATTEMPT", "OPT_OUT"],
        maxReminders: 1,
      });
    expect(staleUpdate.status).toBe(409);

    // PolicyService & AgentOrchestrator honor the effective updated config
    const policy = new PolicyService();
    expect(policy.canExecuteAction(detail.activeConfig, ShipmentOperationType.SWITCH_PAYMENT_MODE).allowed).toBe(
      false
    );
    expect(policy.canExecuteAction(detail.activeConfig, ShipmentOperationType.SCHEDULE_REATTEMPT).allowed).toBe(
      true
    );

    const mockLlm: LlmProvider = {
      providerName: "mock",
      modelName: "mock-1",
      generateStructuredJson: async () => ({
        provider: "mock",
        modelName: "mock-1",
        latencyMs: 1,
        rawText: JSON.stringify({
          detectedLanguage: "TA",
          intent: "REATTEMPT_REQUEST",
          confidence: 0.9,
          extractedEntities: {
            requestedDateExpression: "tomorrow",
            requestedDateIso: null,
            requestedSlot: "MORNING",
            dateConfirmation: null,
            addressLine1: null,
            landmark: null,
            city: null,
            pincode: null,
            addressAppearsIncomplete: null,
            isCorrectingAddress: null,
            wantsPrepaid: null,
            askingAboutCod: null,
            prepaidConfirmed: null,
            customerConfirmation: null,
          },
          clarificationRequired: false,
          clarificationReason: null,
          suggestedResponse: "Ok",
          suggestedNextStep: "VALIDATE_DATE",
          safetyFlags: {
            promptInjectionDetected: false,
            refundOrDiscountRequested: false,
            abuseDetected: false,
            optOutDetected: false,
            unsupportedPromiseAttempted: false,
          },
          reasoning: "Test",
        }),
      }),
    };
    const orchestrator = new AgentOrchestrator(mockLlm);
    const orchResult = await orchestrator.processCustomerMessage({
      context: {
        brandId: "brand_a",
        brandConfig: detail.activeConfig,
        ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        shipmentStatus: ShipmentStatus.NDR_OPEN,
        confirmedState: {},
        recentMessages: [],
      },
      customerMessage: "Tomorrow morning",
    });
    expect(orchResult.metadata.languageSupportedByBrand).toBe(false);
  });

  it("enforces exact verifiedDeliveryRatePercent semantics (zero vs some vs zero-denominator vs unavailable evidence)", () => {
    expect(computeVerifiedDeliveryRatePercent(0, 0, true)).toBeNull();
    expect(computeVerifiedDeliveryRatePercent(0, 10, true)).toBe(0);
    expect(computeVerifiedDeliveryRatePercent(3, 10, true)).toBe(30);
    expect(computeVerifiedDeliveryRatePercent(0, 10, false)).toBeNull();
    expect(computeVerifiedDeliveryRatePercent(3, 10, false)).toBeNull();
  });

  it("counts customersContacted only for DELIVERED/READ outbound messages and deduplicates per shipment", async () => {
    // Unit-level delivery lifecycle check
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "AI_AGENT",
        deliveryStatus: MessageDeliveryStatus.DELIVERED,
      })
    ).toBe(true);
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "SYSTEM",
        deliveryStatus: MessageDeliveryStatus.READ,
      })
    ).toBe(true);
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "AI_AGENT",
        deliveryStatus: MessageDeliveryStatus.FAILED,
      })
    ).toBe(false);
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "AI_AGENT",
        deliveryStatus: MessageDeliveryStatus.PENDING,
      })
    ).toBe(false);
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "AI_AGENT",
        deliveryStatus: MessageDeliveryStatus.SENT,
      })
    ).toBe(false);
    expect(
      isSuccessfulOutboundContactMessage({
        senderType: "CUSTOMER",
        deliveryStatus: MessageDeliveryStatus.DELIVERED,
      })
    ).toBe(false);

    // PrismaOpsRepository.getOverviewMetrics query-contract verification
    const capturedQueries: Array<Record<string, unknown>> = [];
    const mockPrisma = {
      shipment: {
        count: async (args: Record<string, unknown>) => {
          capturedQueries.push(args);
          return capturedQueries.length === 1 ? 4 : 1;
        },
        findMany: async () => [],
      },
      conversation: { count: async () => 0 },
      customerOptOut: { count: async () => 0 },
      humanTakeover: { count: async () => 0 },
      shipmentOperation: { count: async () => 0 },
    } as unknown as PrismaClient;

    const repo = new PrismaOpsRepository(mockPrisma);
    const overview = await repo.getOverviewMetrics(["brand_a"]);

    expect(overview.totalNdrShipments).toBe(4);
    expect(overview.customersContacted).toBe(1);
    expect(overview.verifiedDeliveryRatePercent).toBe(25);

    const contactedWhere = JSON.stringify(capturedQueries[1]);
    expect(contactedWhere).toContain('"DELIVERED"');
    expect(contactedWhere).toContain('"READ"');
    expect(contactedWhere).not.toContain('"FAILED"');
    expect(contactedWhere).not.toContain('"PENDING"');
    expect(contactedWhere).not.toContain('"CUSTOMER"');

    // PrismaOpsRepository.getAnalytics: multiple DELIVERED/READ messages on 1 shipment still count as 1 contacted shipment
    const analyticsMockPrisma = {
      shipment: {
        findMany: async () => [
          {
            id: "s1",
            status: ShipmentStatus.DELIVERED,
            ndrEvents: [{ reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE, attemptedAt: new Date("2026-12-22T08:00:00Z") }],
            conversations: [
              {
                id: "c1",
                status: ConversationStatus.RESOLVED,
                startedAt: new Date("2026-12-22T08:05:00Z"),
                resolvedAt: new Date("2026-12-22T08:15:00Z"),
                messages: [
                  { createdAt: new Date("2026-12-22T08:05:00Z") },
                  { createdAt: new Date("2026-12-22T08:06:00Z") },
                ],
                humanTakeovers: [],
                reminderJobs: [],
              },
            ],
            operations: [],
          },
          {
            id: "s2",
            status: ShipmentStatus.NDR_OPEN,
            ndrEvents: [{ reasonCode: NdrReasonCode.ADDRESS_ISSUE, attemptedAt: new Date("2026-12-22T09:00:00Z") }],
            conversations: [
              {
                id: "c2",
                status: ConversationStatus.OPEN,
                startedAt: new Date("2026-12-22T09:05:00Z"),
                resolvedAt: null,
                messages: [], // Filtered out by Prisma where: deliveryStatus in [DELIVERED, READ]
                humanTakeovers: [],
                reminderJobs: [],
              },
            ],
            operations: [],
          },
        ],
      },
    } as unknown as PrismaClient;

    const analyticsRepo = new PrismaOpsRepository(analyticsMockPrisma);
    const analytics = await analyticsRepo.getAnalytics({ brandIds: ["brand_a"] });
    expect(analytics.totalNdrShipments).toBe(2);
    expect(analytics.customersContacted).toBe(1);
    expect(analytics.physicallyDelivered).toBe(1);
    expect(analytics.verifiedDeliveryRatePercent).toBe(50);
  });

  it("enforces auth, brand scope, and configuration on /api/ops/ndr/sync endpoints", async () => {
    const store = new InMemoryOpsStore();
    const opsService = new OpsService(store, new HumanTakeoverService(store));

    const unconfiguredApp = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
        operatorDirectory: [
          {
            operatorId: "op_global",
            displayName: "Global Operator",
            allowedBrandIds: ["*"],
            devAccessCode: "global-dev-123",
          },
          {
            operatorId: "op_restricted",
            displayName: "Restricted Operator",
            allowedBrandIds: ["brand_a"],
            devAccessCode: "restricted-dev-123",
          },
        ],
      },
    });

    // Unauthenticated rejected
    const unauth = await request(unconfiguredApp).get("/api/ops/ndr/sync/status");
    expect(unauth.status).toBe(401);

    const globalLogin = await request(unconfiguredApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_global", accessCode: "global-dev-123" });
    const globalToken = globalLogin.body.data.token as string;

    const restrictedLogin = await request(unconfiguredApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_restricted", accessCode: "restricted-dev-123" });
    const restrictedToken = restrictedLogin.body.data.token as string;

    // Status works even when TMS is unconfigured
    const statusRes = await request(unconfiguredApp)
      .get("/api/ops/ndr/sync/status")
      .set("Authorization", `Bearer ${globalToken}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.syncStatus.tmsConfigured).toBe(false);

    // Restricted brand operator cannot trigger global TMS sync
    const forbiddenSync = await request(unconfiguredApp)
      .post("/api/ops/ndr/sync")
      .set("Authorization", `Bearer ${restrictedToken}`)
      .send({});
    expect(forbiddenSync.status).toBe(403);

    // Global operator gets 503 TMS_NOT_CONFIGURED when TMS is not configured
    const unconfiguredSync = await request(unconfiguredApp)
      .post("/api/ops/ndr/sync")
      .set("Authorization", `Bearer ${globalToken}`)
      .send({});
    expect(unconfiguredSync.status).toBe(503);
    expect(unconfiguredSync.body.error.code).toBe("TMS_NOT_CONFIGURED");

    // Configured app executes sync and returns syncStatus + result
    const configuredApp = createApp({
      ops: {
        opsService,
        opsAuthSecret: TEST_OPS_SECRET,
        nodeEnv: "development",
        operatorDirectory: [
          {
            operatorId: "op_global",
            displayName: "Global Operator",
            allowedBrandIds: ["*"],
            devAccessCode: "global-dev-123",
          },
        ],
        ndrSync: {
          getStatus: () => ({
            state: "COMPLETED",
            tmsConfigured: true,
            lastSuccessfulSyncAt: "2026-12-27T10:00:05.000Z",
            lastAttemptedSyncAt: "2026-12-27T10:00:00.000Z",
            pagesFetched: 1,
            recordsFetched: 50,
            recordsCreated: 50,
            recordsUpdated: 0,
            recordsUnchanged: 0,
            duplicatesSkipped: 0,
            failedRecords: 0,
            lastError: null,
          }),
          sync: async () => ({
            syncStatus: {
              state: "COMPLETED",
              tmsConfigured: true,
              lastSuccessfulSyncAt: "2026-12-27T10:00:05.000Z",
              lastAttemptedSyncAt: "2026-12-27T10:00:00.000Z",
              pagesFetched: 1,
              recordsFetched: 50,
              recordsCreated: 50,
              recordsUpdated: 0,
              recordsUnchanged: 0,
              duplicatesSkipped: 0,
              failedRecords: 0,
              lastError: null,
            },
            result: {
              tenantKeyId: "default",
              brandId: "multi-brand",
              status: "COMPLETE",
              pagesFetched: 1,
              paginationCompleted: true,
              totalFetched: 50,
              processed: 50,
              created: 50,
              updated: 0,
              unchanged: 0,
              duplicatesSkipped: 0,
              invalidCount: 0,
              failedCount: 0,
              errors: [],
            },
          }),
        },
      },
    });

    const configuredLogin = await request(configuredApp)
      .post("/api/ops/auth/login")
      .send({ operatorId: "op_global", accessCode: "global-dev-123" });
    const configuredToken = configuredLogin.body.data.token as string;

    const syncRes = await request(configuredApp)
      .post("/api/ops/ndr/sync")
      .set("Authorization", `Bearer ${configuredToken}`)
      .send({ status: "open", maxPages: 2, perPage: 25 });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.data.syncStatus.state).toBe("COMPLETED");
    expect(syncRes.body.data.result.totalFetched).toBe(50);

    // Oversized batch (>10 pages) rejected to keep syncs restartable and timeout-safe
    const oversizedSync = await request(configuredApp)
      .post("/api/ops/ndr/sync")
      .set("Authorization", `Bearer ${configuredToken}`)
      .send({ status: "open", maxPages: 50, perPage: 50 });
    expect(oversizedSync.status).toBe(400);
    expect(oversizedSync.body.error.code).toBe("VALIDATION_ERROR");
  });
});
