import type {
  ConversationStatus,
  NdrReasonCode,
  OutcomeVerificationStatus,
  PrismaClient,
  RecoveryActionCode,
} from "@prisma/client";
import type { MlClient } from "../ml";
import type { CollectorStatusSnapshot, TmsOutcomeCollectorService } from "./tms-outcome-collector";

export interface IntelligenceOverviewFilters {
  brandIds: string[] | null;
  dateFrom?: Date;
  dateTo?: Date;
  reasonCode?: NdrReasonCode;
  workflowStatus?: ConversationStatus;
  actionType?: RecoveryActionCode;
  verificationStatus?: OutcomeVerificationStatus;
  page: number;
  pageSize: number;
}

export interface ExplainableDecisionItem {
  id: string;
  brandId: string;
  awb: string;
  recommendedAction: string | null;
  authoritativeAction: string;
  executedAction: string | null;
  executionStatus: string | null;
  humanOverridden: boolean;
  overrideReason: string | null;
  selectionReason: string;
  influencingSignals: Record<string, unknown>;
  modelVersion: string;
  readinessStatus: string;
  selectionProbability: number | null;
  outcomeVerified: boolean;
  verifiedOutcome: string | null;
  decidedAt: string;
}

export type ReadinessDimensionStatus =
  | "READY"
  | "ACTIVE"
  | "NOT_READY"
  | "PENDING_EXTERNAL_DATA"
  | "BLOCKED";

export interface ModelReadinessDimension {
  simulation_status: ReadinessDimensionStatus;
  deployment_engineering_status: ReadinessDimensionStatus;
  operational_promotion_status: ReadinessDimensionStatus;
  simulation_checks: Record<string, boolean>;
  deployment_checks: Record<string, boolean>;
  operational_checks: Record<string, boolean>;
  blockers: string[];
  warnings: string[];
  model_version: string;
  dataset_provenance: string;
  evaluated_at: string;
}

export interface OperatorIntelligenceOverview {
  generatedAt: string;
  operationalOverview: {
    totalNdrRecords: number;
    ndrReasonDistribution: Array<{ reasonCode: string; count: number }>;
    shipmentStatusDistribution: Array<{ status: string; count: number }>;
    workflowStateDistribution: Array<{ state: string; count: number }>;
    conversationCount: number;
    reattemptRequests: number;
    addressUpdateRequests: number;
    prepaidRequests: number;
    redirectRequests: number;
    optOuts: number;
    unresolvedCases: number;
    verifiedDeliveredOutcomes: number;
    verifiedRtoOutcomes: number;
    unverifiedOutcomes: number;
    conflictingOutcomes: number;
    ingestionErrorCount: number;
  };
  collectorStatus: CollectorStatusSnapshot;
  recoveryIntelligence: {
    readinessStatus: "READY" | "NOT_READY";
    modelVersion: string;
    trainingDatasetSize: number;
    verifiedOutcomeCoverage: number;
    missingEvidence: string[];
    limitations: string[];
    stages?: Record<string, boolean>;
    simulationSummary?: {
      status: string;
      modelVersion: string | null;
      selectedModel: string | null;
      isCalibratedProbability: boolean;
      calibrationMethod: string;
      inferenceTelemetry?: Record<string, unknown>;
    };
  };
  decisionIntelligence: {
    banditReadinessStatus: "READY" | "NOT_READY";
    decisionCount: number;
    executedActionCount: number;
    failedExecutionCount: number;
    rewardEventCount: number;
    verifiedRewardCoveragePercent: number | null;
    shadowRecommendations: number;
    humanOverrides: number;
    unresolvedAttributionCount: number;
    actionDistribution: Array<{ action: string; count: number }>;
    stages?: Record<string, boolean>;
  };
  readinessDimensions: {
    recoveryPrediction: ModelReadinessDimension;
    linucbBandit: ModelReadinessDimension;
  };
  schedulingIntelligence: {
    rankingMode: "DETERMINISTIC_PREFERENCE_ONLY";
    modelReadiness: "NOT_READY" | "READY";
    tmsValidationRequired: boolean;
    capacityStatusDistribution: Array<{ status: string; count: number }>;
    unknownCapacityCount: number;
    holidayExclusionsCount: number;
    confirmedBookingsCount: number;
  };
  explainabilityLog: {
    items: ExplainableDecisionItem[];
    page: number;
    pageSize: number;
    total: number;
  };
}

export class OperatorIntelligenceService {
  constructor(
    private readonly prisma: PrismaClient | null,
    private readonly mlClient?: MlClient,
    private readonly collectorService?: TmsOutcomeCollectorService
  ) {}

  private defaultCollectorStatus(): CollectorStatusSnapshot {
    return (
      this.collectorService?.getStatusSnapshot() ?? {
        lastRunAt: null,
        inProgress: false,
        successCount: 0,
        failureCount: 0,
        shipmentsInspected: 0,
        eventsIngested: 0,
        duplicates: 0,
        conflicts: 0,
        lastError: null,
      }
    );
  }

  async getIntelligenceOverview(
    filters: IntelligenceOverviewFilters
  ): Promise<OperatorIntelligenceOverview> {
    const mlDiag = this.mlClient ? await this.mlClient.getReadinessDiagnostics() : null;
    const recDiag = (mlDiag?.recovery_prediction as Record<string, unknown> | undefined) ?? {};
    const recStages =
      (mlDiag?.recovery_prediction_stages as Record<string, boolean> | undefined) ?? undefined;
    const recSimDiag =
      (mlDiag?.recovery_simulation as Record<string, unknown> | undefined) ?? undefined;
    const banditDiag = (mlDiag?.decision_bandit as Record<string, unknown> | undefined) ?? {};
    const banditStages =
      (mlDiag?.decision_bandit_stages as Record<string, boolean> | undefined) ?? undefined;
    const readinessV2 =
      (mlDiag?.readiness_v2 as Record<string, Record<string, unknown>> | undefined) ?? undefined;

    if (!this.prisma) {
      return this.emptyOverview(
        filters,
        recDiag,
        banditDiag,
        recStages,
        banditStages,
        recSimDiag,
        mlDiag !== null,
        readinessV2
      );
    }

    const brandWhere = filters.brandIds ? { brandId: { in: filters.brandIds } } : {};
    const ndrDateWhere =
      filters.dateFrom || filters.dateTo
        ? {
            attemptedAt: {
              ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
              ...(filters.dateTo ? { lte: filters.dateTo } : {}),
            },
          }
        : {};
    const ndrWhere = {
      ...brandWhere,
      ...ndrDateWhere,
      ...(filters.reasonCode ? { reasonCode: filters.reasonCode } : {}),
    };

    const [
      totalNdrRecords,
      ndrReasons,
      shipmentStatuses,
      conversations,
      optOuts,
      outcomeStates,
      decisionLogsTotal,
      decisionLogsPage,
      executedActionCount,
      failedExecutionCount,
      humanOverrides,
      rewardEventsCount,
      verifiedRewardsCount,
      actionDist,
      slotCapacities,
      holidayExclusionsCount,
      confirmedBookingsCount,
      ingestionErrorCount,
    ] = await Promise.all([
      this.prisma.ndrEvent.count({ where: ndrWhere }),
      this.prisma.ndrEvent.groupBy({
        by: ["reasonCode"],
        where: ndrWhere,
        _count: { _all: true },
      }),
      this.prisma.shipment.groupBy({
        by: ["status"],
        where: brandWhere,
        _count: { _all: true },
      }),
      this.prisma.conversation.groupBy({
        by: ["status"],
        where: {
          ...brandWhere,
          ...(filters.workflowStatus ? { status: filters.workflowStatus } : {}),
        },
        _count: { _all: true },
      }),
      this.prisma.customerOptOut.count({ where: { ...brandWhere, status: "ACTIVE" } }),
      this.prisma.recoveryOutcomeState.groupBy({
        by: ["currentOutcome", "verificationStatus"],
        where: {
          ...brandWhere,
          ...(filters.verificationStatus
            ? { verificationStatus: filters.verificationStatus }
            : {}),
        },
        _count: { _all: true },
      }),
      this.prisma.recoveryDecisionLog.count({
        where: {
          ...brandWhere,
          ...(filters.actionType ? { authoritativeAction: filters.actionType } : {}),
        },
      }),
      this.prisma.recoveryDecisionLog.findMany({
        where: {
          ...brandWhere,
          ...(filters.actionType ? { authoritativeAction: filters.actionType } : {}),
        },
        orderBy: { decidedAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
        include: {
          shipment: { select: { awb: true } },
          rewardEvents: {
            select: { verifiedOutcome: true, rewardStatus: true },
            take: 1,
          },
        },
      }),
      this.prisma.recoveryDecisionLog.count({
        where: { ...brandWhere, executedAction: { not: null } },
      }),
      this.prisma.recoveryDecisionLog.count({
        where: { ...brandWhere, executionStatus: "FAILED" },
      }),
      this.prisma.recoveryDecisionLog.count({
        where: { ...brandWhere, humanOverridden: true },
      }),
      this.prisma.recoveryRewardEvent.count({ where: brandWhere }),
      this.prisma.recoveryRewardEvent.count({
        where: { ...brandWhere, rewardStatus: "COMPUTED" },
      }),
      this.prisma.recoveryDecisionLog.groupBy({
        by: ["authoritativeAction"],
        where: brandWhere,
        _count: { _all: true },
      }),
      this.prisma.deliverySlotCapacity.groupBy({
        by: ["availabilityStatus"],
        where: brandWhere,
        _count: { _all: true },
      }),
      this.prisma.deliveryHoliday.count({ where: brandWhere }),
      this.prisma.deliverySlotBooking.count({
        where: { ...brandWhere, bookingStatus: "CONFIRMED" },
      }),
      this.prisma.outcomeIngestionError.count({
        where: filters.brandIds ? { brandId: { in: filters.brandIds } } : {},
      }),
    ]);

    const stateCounts = await this.prisma.conversationState.groupBy({
      by: ["outcome"],
      where: { conversation: brandWhere },
      _count: { _all: true },
    });

    const outcomeByType = new Map<string, number>();
    for (const row of stateCounts) {
      if (row.outcome) outcomeByType.set(row.outcome, row._count._all);
    }

    let verifiedDelivered = 0;
    let verifiedRto = 0;
    let unverifiedOutcomes = 0;
    let conflictingOutcomes = 0;
    let unresolvedCases = 0;
    for (const row of outcomeStates) {
      if (row.verificationStatus === "CONFLICTING") {
        conflictingOutcomes += row._count._all;
      } else if (row.verificationStatus === "UNVERIFIED") {
        unverifiedOutcomes += row._count._all;
      }
      if (row.currentOutcome === "DELIVERED" && row.verificationStatus === "VERIFIED") {
        verifiedDelivered += row._count._all;
      } else if (row.currentOutcome === "RTO" && row.verificationStatus === "VERIFIED") {
        verifiedRto += row._count._all;
      } else if (row.currentOutcome === "UNRESOLVED" || row.currentOutcome === "UNKNOWN") {
        unresolvedCases += row._count._all;
      }
    }

    const totalOutcomes = outcomeStates.reduce((acc, r) => acc + r._count._all, 0);
    const verifiedOutcomeCoverage =
      totalOutcomes > 0
        ? Number((((verifiedDelivered + verifiedRto) / totalOutcomes) * 100).toFixed(2))
        : 0;

    const unknownCapCount = slotCapacities
      .filter(
        (c) =>
          c.availabilityStatus === "UNKNOWN" ||
          c.availabilityStatus === "NEEDS_TMS_VALIDATION"
      )
      .reduce((acc, c) => acc + c._count._all, 0);

    const explainabilityItems: ExplainableDecisionItem[] = decisionLogsPage.map((row) => {
      const ctx = (row.contextSnapshot as Record<string, unknown>) ?? {};
      // Strictly strip any unexpected PII keys before returning
      const safeSignals: Record<string, unknown> = {
        ndr_reason: ctx.ndr_reason ?? null,
        payment_mode: ctx.payment_mode ?? null,
        attempt_no: ctx.attempt_no ?? null,
        customer_engaged: ctx.customer_engaged ?? null,
        pincode_prefix2: ctx.pincode_prefix2 ?? null,
        city: ctx.city ?? null,
      };
      const firstReward = row.rewardEvents[0];
      return {
        id: row.id,
        brandId: row.brandId,
        awb: row.shipment.awb,
        recommendedAction: row.shadowRecommendedAction,
        authoritativeAction: row.authoritativeAction,
        executedAction: row.executedAction,
        executionStatus: row.executionStatus,
        humanOverridden: row.humanOverridden,
        overrideReason: row.overrideReason,
        selectionReason: row.selectionReason,
        influencingSignals: safeSignals,
        modelVersion: row.modelVersion,
        readinessStatus: row.shadowReadinessStatus,
        selectionProbability: row.selectionProbability,
        outcomeVerified:
          firstReward?.verifiedOutcome === "DELIVERED" ||
          firstReward?.verifiedOutcome === "RTO",
        verifiedOutcome: firstReward?.verifiedOutcome ?? null,
        decidedAt: row.decidedAt.toISOString(),
      };
    });

    const deliveredTarget =
      (recDiag.DELIVERED_AFTER_ACTION as Record<string, unknown> | undefined) ?? {};

    return {
      generatedAt: new Date().toISOString(),
      operationalOverview: {
        totalNdrRecords,
        ndrReasonDistribution: ndrReasons.map((r) => ({
          reasonCode: r.reasonCode,
          count: r._count._all,
        })),
        shipmentStatusDistribution: shipmentStatuses.map((s) => ({
          status: s.status,
          count: s._count._all,
        })),
        workflowStateDistribution: conversations.map((c) => ({
          state: c.status,
          count: c._count._all,
        })),
        conversationCount: conversations.reduce((acc, c) => acc + c._count._all, 0),
        reattemptRequests: outcomeByType.get("REATTEMPT_SCHEDULED") ?? 0,
        addressUpdateRequests: outcomeByType.get("ADDRESS_UPDATED") ?? 0,
        prepaidRequests: outcomeByType.get("PREPAID_SWITCHED") ?? 0,
        redirectRequests: outcomeByType.get("REDIRECTED") ?? 0,
        optOuts,
        unresolvedCases,
        verifiedDeliveredOutcomes: verifiedDelivered,
        verifiedRtoOutcomes: verifiedRto,
        unverifiedOutcomes,
        conflictingOutcomes,
        ingestionErrorCount,
      },
      collectorStatus: this.defaultCollectorStatus(),
      recoveryIntelligence: {
        readinessStatus:
          deliveredTarget.readiness_status === "READY" ? "READY" : "NOT_READY",
        modelVersion: String(deliveredTarget.model_version ?? "recovery-untrained-v0"),
        trainingDatasetSize: Number(deliveredTarget.observed_verified_count ?? 0),
        verifiedOutcomeCoverage,
        missingEvidence: Array.isArray(deliveredTarget.missing_evidence)
          ? (deliveredTarget.missing_evidence as string[])
          : [
              "Minimum 200 verified OBSERVED post-action DELIVERED/RTO outcomes required before training.",
              "TMS sandbox currently exposes NDR intake & reattempt scheduling without physical DELIVERED completions.",
            ],
        limitations: [
          "Reattempts scheduled in TMS are never counted as physical deliveries.",
          "Recovery predictors remain NOT_READY until verified TMS delivery/RTO telemetry is ingested.",
        ],
        stages: recStages,
        simulationSummary: recSimDiag
          ? {
              status: String(recSimDiag.status ?? "NOT_READY"),
              modelVersion: (recSimDiag.model_version as string | null) ?? null,
              selectedModel: (recSimDiag.selected_model as string | null) ?? null,
              isCalibratedProbability: Boolean(recSimDiag.is_calibrated_probability),
              calibrationMethod: String(recSimDiag.calibration_method ?? "none_raw"),
              inferenceTelemetry:
                (recSimDiag.inference_telemetry as Record<string, unknown> | undefined) ??
                undefined,
            }
          : undefined,
      },
      decisionIntelligence: {
        banditReadinessStatus:
          banditDiag.readiness_status === "READY" ? "READY" : "NOT_READY",
        decisionCount: decisionLogsTotal,
        executedActionCount,
        failedExecutionCount,
        rewardEventCount: rewardEventsCount,
        verifiedRewardCoveragePercent:
          decisionLogsTotal > 0
            ? Number(((verifiedRewardsCount / decisionLogsTotal) * 100).toFixed(2))
            : null,
        shadowRecommendations: decisionLogsTotal,
        humanOverrides,
        unresolvedAttributionCount: Math.max(0, decisionLogsTotal - verifiedRewardsCount),
        actionDistribution: actionDist.map((a) => ({
          action: a.authoritativeAction,
          count: a._count._all,
        })),
        stages: banditStages,
      },
      readinessDimensions: this.buildReadinessDimensions(
        mlDiag !== null,
        readinessV2,
        verifiedDelivered + verifiedRto,
        verifiedRewardsCount
      ),
      schedulingIntelligence: {
        rankingMode: "DETERMINISTIC_PREFERENCE_ONLY",
        modelReadiness: "NOT_READY",
        tmsValidationRequired: true,
        capacityStatusDistribution: slotCapacities.map((c) => ({
          status: c.availabilityStatus,
          count: c._count._all,
        })),
        unknownCapacityCount: unknownCapCount,
        holidayExclusionsCount,
        confirmedBookingsCount,
      },
      explainabilityLog: {
        items: explainabilityItems,
        page: filters.page,
        pageSize: filters.pageSize,
        total: decisionLogsTotal,
      },
    };
  }

  private buildReadinessDimensions(
    mlReachable: boolean,
    readinessV2: Record<string, Record<string, unknown>> | undefined,
    verifiedObservedOutcomes: number,
    verifiedRewardPairs: number
  ): {
    recoveryPrediction: ModelReadinessDimension;
    linucbBandit: ModelReadinessDimension;
  } {
    const nowIso = new Date().toISOString();
    const mapOne = (
      raw: Record<string, unknown> | undefined,
      defaultVersion: string,
      defaultOpBlocker: string
    ): ModelReadinessDimension => {
      if (!mlReachable || !raw) {
        return {
          simulation_status: "NOT_READY",
          deployment_engineering_status: "NOT_READY",
          operational_promotion_status: "PENDING_EXTERNAL_DATA",
          simulation_checks: { ml_service_reachable: false },
          deployment_checks: {
            ml_service_reachable: false,
            api_integration_ready: false,
            timeouts_and_fallbacks_configured: true,
            pii_safe_logging: true,
            prisma_persistence_configured: Boolean(this.prisma),
          },
          operational_checks: {
            external_evidence_sufficient: false,
          },
          blockers: ["Python ML service unavailable or timed out.", defaultOpBlocker],
          warnings: ["Fallback mode active; deterministic rules govern all operational actions."],
          model_version: defaultVersion,
          dataset_provenance: "SIMULATED",
          evaluated_at: nowIso,
        };
      }

      const rawDepChecks = (raw.deployment_checks as Record<string, boolean> | undefined) ?? {};
      const mergedDepChecks: Record<string, boolean> = {
        ...rawDepChecks,
        ml_service_reachable: true,
        api_integration_ready: true,
        prisma_persistence_configured: Boolean(this.prisma),
      };
      const depReady = Object.values(mergedDepChecks).every(Boolean);

      return {
        simulation_status: (raw.simulation_status as ReadinessDimensionStatus) ?? "NOT_READY",
        deployment_engineering_status: depReady ? "READY" : "NOT_READY",
        operational_promotion_status:
          (raw.operational_promotion_status as ReadinessDimensionStatus) ?? "PENDING_EXTERNAL_DATA",
        simulation_checks: (raw.simulation_checks as Record<string, boolean> | undefined) ?? {},
        deployment_checks: mergedDepChecks,
        operational_checks: (raw.operational_checks as Record<string, boolean> | undefined) ?? {},
        blockers: Array.isArray(raw.blockers) ? (raw.blockers as string[]) : [defaultOpBlocker],
        warnings: Array.isArray(raw.warnings) ? (raw.warnings as string[]) : [],
        model_version: String(raw.model_version ?? defaultVersion),
        dataset_provenance: String(raw.dataset_provenance ?? "SIMULATED"),
        evaluated_at: String(raw.evaluated_at ?? nowIso),
      };
    };

    return {
      recoveryPrediction: mapOne(
        readinessV2?.recovery_prediction,
        "exp-recovery-sim-v2-seed42",
        `Operational promotion pending genuine delivery outcome data (${verifiedObservedOutcomes}/200 verified OBSERVED outcomes).`
      ),
      linucbBandit: mapOne(
        readinessV2?.linucb_bandit,
        "linucb-sim-v2",
        `Operational promotion pending genuine decision/reward evidence (${verifiedRewardPairs}/100 verified OBSERVED pairs) and deterministic baseline comparison.`
      ),
    };
  }

  private emptyOverview(
    filters: IntelligenceOverviewFilters,
    recDiag: Record<string, unknown>,
    banditDiag: Record<string, unknown>,
    recStages?: Record<string, boolean>,
    banditStages?: Record<string, boolean>,
    recSimDiag?: Record<string, unknown>,
    mlReachable = false,
    readinessV2?: Record<string, Record<string, unknown>>
  ): OperatorIntelligenceOverview {
    const deliveredTarget =
      (recDiag.DELIVERED_AFTER_ACTION as Record<string, unknown> | undefined) ?? {};
    return {
      generatedAt: new Date().toISOString(),
      operationalOverview: {
        totalNdrRecords: 0,
        ndrReasonDistribution: [],
        shipmentStatusDistribution: [],
        workflowStateDistribution: [],
        conversationCount: 0,
        reattemptRequests: 0,
        addressUpdateRequests: 0,
        prepaidRequests: 0,
        redirectRequests: 0,
        optOuts: 0,
        unresolvedCases: 0,
        verifiedDeliveredOutcomes: 0,
        verifiedRtoOutcomes: 0,
        unverifiedOutcomes: 0,
        conflictingOutcomes: 0,
        ingestionErrorCount: 0,
      },
      collectorStatus: this.defaultCollectorStatus(),
      recoveryIntelligence: {
        readinessStatus:
          deliveredTarget.readiness_status === "READY" ? "READY" : "NOT_READY",
        modelVersion: String(deliveredTarget.model_version ?? "recovery-untrained-v0"),
        trainingDatasetSize: 0,
        verifiedOutcomeCoverage: 0,
        missingEvidence: [
          "Minimum 200 verified OBSERVED post-action DELIVERED/RTO outcomes required.",
        ],
        limitations: [
          "Database repository unavailable or empty; no fabricated predictions returned.",
        ],
        stages: recStages,
        simulationSummary: recSimDiag
          ? {
              status: String(recSimDiag.status ?? "NOT_READY"),
              modelVersion: (recSimDiag.model_version as string | null) ?? null,
              selectedModel: (recSimDiag.selected_model as string | null) ?? null,
              isCalibratedProbability: Boolean(recSimDiag.is_calibrated_probability),
              calibrationMethod: String(recSimDiag.calibration_method ?? "none_raw"),
            }
          : undefined,
      },
      decisionIntelligence: {
        banditReadinessStatus:
          banditDiag.readiness_status === "READY" ? "READY" : "NOT_READY",
        decisionCount: 0,
        executedActionCount: 0,
        failedExecutionCount: 0,
        rewardEventCount: 0,
        verifiedRewardCoveragePercent: null,
        shadowRecommendations: 0,
        humanOverrides: 0,
        unresolvedAttributionCount: 0,
        actionDistribution: [],
        stages: banditStages,
      },
      readinessDimensions: this.buildReadinessDimensions(mlReachable, readinessV2, 0, 0),
      schedulingIntelligence: {
        rankingMode: "DETERMINISTIC_PREFERENCE_ONLY",
        modelReadiness: "NOT_READY",
        tmsValidationRequired: true,
        capacityStatusDistribution: [],
        unknownCapacityCount: 0,
        holidayExclusionsCount: 0,
        confirmedBookingsCount: 0,
      },
      explainabilityLog: {
        items: [],
        page: filters.page,
        pageSize: filters.pageSize,
        total: 0,
      },
    };
  }
}
