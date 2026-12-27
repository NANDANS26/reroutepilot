import type {
  ConversationStatus,
  HumanTakeoverStatus,
  NdrReasonCode,
  ShipmentStatus,
} from "@prisma/client";
import { AppError } from "../../shared/appError";
import { resolveBrandAgentConfig } from "../agent";
import type { MlClient } from "../ml";
import type { HumanTakeoverRecord, HumanTakeoverService } from "../takeover";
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
  OpsShipmentListItem,
  OpsTakeoverListItem,
  OpsTimelineItem,
  PaginatedResult,
  UpdateBrandConfigInput,
} from "./ops.types";

export class OpsService {
  constructor(
    private readonly repository: OpsRepository,
    private readonly takeoverService: HumanTakeoverService,
    private readonly mlClient?: MlClient
  ) {}

  listBrands(brandIds: string[] | null): Promise<OpsBrandOption[]> {
    return this.repository.listAuthorizedBrands(brandIds);
  }

  getOverview(brandIds: string[] | null): Promise<OpsOverviewMetrics> {
    return this.repository.getOverviewMetrics(brandIds);
  }

  listShipments(params: {
    brandIds: string[] | null;
    search?: string;
    reasonCode?: NdrReasonCode;
    shipmentStatus?: ShipmentStatus;
    conversationStatus?: ConversationStatus;
    dateFrom?: Date;
    dateTo?: Date;
    page: number;
    pageSize: number;
    sortBy: "updatedAt" | "createdAt" | "awb";
    sortOrder: "asc" | "desc";
  }): Promise<PaginatedResult<OpsShipmentListItem>> {
    return this.repository.listShipments(params);
  }

  async getShipmentDetail(
    brandIds: string[] | null,
    shipmentId: string
  ): Promise<OpsShipmentDetail> {
    const detail = await this.repository.getShipmentDetail(brandIds, shipmentId);
    if (!detail) {
      throw new AppError("Shipment not found in your authorized scope.", 404, "SHIPMENT_NOT_FOUND");
    }
    if (this.mlClient?.isConfigured() && detail.ndrEvents.length > 0) {
      const latestNdr = detail.ndrEvents[0]!;
      const mlNdrPrediction = await this.mlClient.predictNdr({
        brand: detail.brandName,
        attemptNo: latestNdr.attemptNo,
        paymentMode: detail.paymentMode,
        codAmount: detail.codAmount ? Number(detail.codAmount) : 0,
        city: detail.city,
        pincode: detail.pincode,
        attemptedAt: latestNdr.attemptedAt,
      });
      if (mlNdrPrediction) {
        return { ...detail, mlNdrPrediction };
      }
    }
    return detail;
  }

  async getShipmentTimeline(
    brandIds: string[] | null,
    shipmentId: string
  ): Promise<OpsTimelineItem[]> {
    const timeline = await this.repository.getShipmentTimeline(brandIds, shipmentId);
    if (!timeline) {
      throw new AppError("Shipment not found in your authorized scope.", 404, "SHIPMENT_NOT_FOUND");
    }
    return timeline;
  }

  listConversations(params: {
    brandIds: string[] | null;
    status?: ConversationStatus;
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsConversationListItem>> {
    return this.repository.listConversations(params);
  }

  async getConversationDetail(
    brandIds: string[] | null,
    conversationId: string
  ): Promise<OpsConversationDetail> {
    const detail = await this.repository.getConversationDetail(brandIds, conversationId);
    if (!detail) {
      throw new AppError(
        "Conversation not found in your authorized scope.",
        404,
        "CONVERSATION_NOT_FOUND"
      );
    }
    return detail;
  }

  listTakeovers(params: {
    brandIds: string[] | null;
    status?: HumanTakeoverStatus;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTakeoverListItem>> {
    return this.repository.listTakeovers(params);
  }

  async assignTakeover(params: {
    brandIds: string[] | null;
    takeoverId: string;
    operatorRef: string;
  }): Promise<HumanTakeoverRecord> {
    const owned = await this.repository.findTakeoverBrand(params.brandIds, params.takeoverId);
    if (!owned) {
      throw new AppError(
        "Human takeover not found in your authorized scope.",
        404,
        "TAKEOVER_NOT_FOUND"
      );
    }
    return this.takeoverService.assignTakeover({
      brandId: owned.brandId,
      takeoverId: owned.id,
      operatorRef: params.operatorRef,
    });
  }

  async resolveTakeover(params: {
    brandIds: string[] | null;
    takeoverId: string;
    resolutionNotes?: string | null;
    close?: boolean;
  }): Promise<HumanTakeoverRecord> {
    const owned = await this.repository.findTakeoverBrand(params.brandIds, params.takeoverId);
    if (!owned) {
      throw new AppError(
        "Human takeover not found in your authorized scope.",
        404,
        "TAKEOVER_NOT_FOUND"
      );
    }
    return this.takeoverService.resolveTakeover({
      brandId: owned.brandId,
      takeoverId: owned.id,
      resolutionNotes: params.resolutionNotes,
      close: params.close,
    });
  }

  async resumeAutomation(params: {
    brandIds: string[] | null;
    conversationId: string;
    actorId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }> {
    const owned = await this.repository.findConversationBrand(
      params.brandIds,
      params.conversationId
    );
    if (!owned) {
      throw new AppError(
        "Conversation not found in your authorized scope.",
        404,
        "CONVERSATION_NOT_FOUND"
      );
    }
    return this.takeoverService.resumeAutomation({
      brandId: owned.brandId,
      conversationId: owned.id,
      actorId: params.actorId,
    });
  }

  listGlobalTimeline(params: {
    brandIds: string[] | null;
    eventType?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<OpsTimelineItem>> {
    return this.repository.listGlobalTimeline(params);
  }

  getAnalytics(filters: OpsAnalyticsFilters): Promise<OpsAnalyticsResult> {
    return this.repository.getAnalytics(filters);
  }

  listBrandConfigs(brandIds: string[] | null): Promise<OpsBrandConfigItem[]> {
    return this.repository.listBrandConfigs(brandIds);
  }

  async getBrandConfigDetail(
    brandIds: string[] | null,
    brandId: string
  ): Promise<OpsBrandConfigDetail> {
    const detail = await this.repository.getBrandConfigDetail(brandIds, brandId);
    if (!detail) {
      throw new AppError("Brand configuration not found in your authorized scope.", 404, "BRAND_NOT_FOUND");
    }
    return detail;
  }

  async updateBrandConfig(
    brandIds: string[] | null,
    input: UpdateBrandConfigInput
  ): Promise<OpsBrandConfigDetail> {
    if (brandIds && !brandIds.includes(input.brandId)) {
      throw new AppError(
        "You are not authorized to modify this brand's configuration.",
        403,
        "BRAND_ACCESS_DENIED"
      );
    }

    let validated;
    try {
      validated = resolveBrandAgentConfig(input.brandId, {
        communicationTone: input.communicationTone,
        supportedLanguages: input.supportedLanguages,
        allowedActions: input.allowedActions,
        maxReminders: input.maxReminders,
      });
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : "Invalid brand configuration.",
        400,
        "INVALID_BRAND_CONFIG"
      );
    }

    return this.repository.updateBrandConfig(brandIds, {
      ...input,
      communicationTone: validated.communicationTone,
      supportedLanguages: validated.supportedLanguages,
      allowedActions: validated.allowedActions,
      maxReminders: validated.maxReminders,
    });
  }
}
