import {
  Prisma,
  type PrismaClient,
  RecoveryActionCode,
} from "@prisma/client";
import type { MlDecisionContextV1 } from "../ml";
import type {
  DecisionLogSink,
  RewardComputationResult,
  ShadowDecisionRecord,
} from "./decision-shadow.service";

export class PrismaDecisionLogSink implements DecisionLogSink {
  constructor(private readonly prisma: PrismaClient) {}

  async appendDecisionLog(record: ShadowDecisionRecord): Promise<void> {
    try {
      await this.prisma.recoveryDecisionLog.create({
        data: {
          id: record.decisionId,
          brandId: record.brandId,
          shipmentId: record.shipmentId,
          ndrEventId: record.ndrEventId,
          conversationId: record.conversationId,
          contextVersion: record.contextVersion,
          contextSnapshot: record.contextSnapshot as unknown as Prisma.InputJsonValue,
          eligibleActions: record.eligibleActions as unknown as Prisma.InputJsonValue,
          policyExclusions: record.policyExclusions as unknown as Prisma.InputJsonValue,
          authoritativeAction: record.authoritativeAction,
          executedAction: record.executedAction,
          executedAt: record.executedAt ? new Date(record.executedAt) : undefined,
          executionStatus: record.executionStatus,
          humanOverridden: record.humanOverridden,
          overrideReason: record.overrideReason,
          shadowRecommendedAction: record.shadowRecommendedAction,
          shadowActionEligible: record.shadowActionEligible,
          shadowReadinessStatus: record.shadowReadinessStatus,
          selectionProbability: record.selectionProbability,
          selectionReason: record.selectionReason,
          modelVersion: record.modelVersion,
          policyVersion: record.policyVersion,
          provenance: record.provenance,
          decidedAt: new Date(record.decidedAt),
        },
      });
    } catch (err) {
      // Idempotent duplicate decisionId guard
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return;
      }
      throw err;
    }
  }

  async updateExecution(
    decisionId: string,
    patch: {
      executedAction: RecoveryActionCode;
      executedAt: string;
      executionStatus: string;
      humanOverridden: boolean;
      overrideReason?: string;
    }
  ): Promise<boolean> {
    // Conditional update prevents concurrent requests from overwriting an already-recorded execution
    const res = await this.prisma.recoveryDecisionLog.updateMany({
      where: {
        id: decisionId,
        executionStatus: null,
      },
      data: {
        executedAction: patch.executedAction,
        executedAt: new Date(patch.executedAt),
        executionStatus: patch.executionStatus,
        humanOverridden: patch.humanOverridden,
        overrideReason: patch.overrideReason,
      },
    });
    return res.count > 0;
  }

  async findDecision(decisionId: string): Promise<ShadowDecisionRecord | null> {
    const row = await this.prisma.recoveryDecisionLog.findUnique({
      where: { id: decisionId },
    });
    if (!row) return null;
    return this.toRecord(row);
  }

  async findLatestExecutedDecisionForShipment(
    shipmentId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null> {
    const row = await this.prisma.recoveryDecisionLog.findFirst({
      where: {
        shipmentId,
        brandId,
        executedAction: { not: null },
        executionStatus: { in: ["SUCCEEDED", "OVERRIDDEN"] },
      },
      orderBy: { executedAt: "desc" },
    });
    return row ? this.toRecord(row) : null;
  }

  async findLatestDecisionForConversation(
    conversationId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null> {
    const row = await this.prisma.recoveryDecisionLog.findFirst({
      where: { conversationId, brandId },
      orderBy: { decidedAt: "desc" },
    });
    return row ? this.toRecord(row) : null;
  }

  async saveRewardAttribution(
    decisionId: string,
    outcomeEventId: string | undefined,
    reward: RewardComputationResult
  ): Promise<"SAVED" | "DUPLICATE"> {
    const decision = await this.prisma.recoveryDecisionLog.findUnique({
      where: { id: decisionId },
      select: { brandId: true, provenance: true, humanOverridden: true },
    });
    if (!decision) {
      throw new Error(`Decision ${decisionId} not found for reward attribution.`);
    }

    try {
      await this.prisma.recoveryRewardEvent.create({
        data: {
          brandId: decision.brandId,
          decisionId,
          outcomeEventId,
          rewardVersion: reward.rewardVersion,
          rewardStatus: reward.rewardStatus,
          deliveryReward: reward.deliveryReward,
          engagementReward: reward.engagementReward,
          acceptanceReward: reward.acceptanceReward,
          avoidedRtoReward: reward.avoidedRtoReward,
          operationalCost: reward.operationalCost,
          policyPenalty: reward.policyPenalty,
          totalReward: reward.totalReward,
          provenance: decision.provenance,
        },
      });
      return "SAVED";
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return "DUPLICATE";
      }
      throw err;
    }
  }

  private toRecord(row: {
    id: string;
    brandId: string;
    shipmentId: string;
    ndrEventId: string | null;
    conversationId: string | null;
    contextVersion: string;
    contextSnapshot: Prisma.JsonValue;
    eligibleActions: Prisma.JsonValue;
    policyExclusions: Prisma.JsonValue;
    authoritativeAction: RecoveryActionCode;
    executedAction: RecoveryActionCode | null;
    executedAt: Date | null;
    executionStatus: string | null;
    humanOverridden: boolean;
    overrideReason: string | null;
    shadowRecommendedAction: RecoveryActionCode | null;
    shadowActionEligible: boolean | null;
    shadowReadinessStatus: string;
    selectionProbability: number | null;
    selectionReason: string;
    modelVersion: string;
    policyVersion: string;
    provenance: "OBSERVED" | "INFERRED" | "SIMULATED";
    decidedAt: Date;
  }): ShadowDecisionRecord {
    return {
      decisionId: row.id,
      brandId: row.brandId,
      shipmentId: row.shipmentId,
      ndrEventId: row.ndrEventId ?? undefined,
      conversationId: row.conversationId ?? undefined,
      contextVersion: "v1",
      contextSnapshot: row.contextSnapshot as unknown as MlDecisionContextV1,
      eligibleActions: row.eligibleActions as unknown as RecoveryActionCode[],
      policyExclusions: row.policyExclusions as unknown as ShadowDecisionRecord["policyExclusions"],
      authoritativeAction: row.authoritativeAction,
      executedAction: row.executedAction ?? undefined,
      executedAt: row.executedAt?.toISOString(),
      executionStatus: row.executionStatus ?? undefined,
      humanOverridden: row.humanOverridden,
      overrideReason: row.overrideReason ?? undefined,
      shadowRecommendedAction: row.shadowRecommendedAction,
      shadowActionEligible: row.shadowActionEligible,
      shadowReadinessStatus: row.shadowReadinessStatus,
      selectionProbability: row.selectionProbability,
      selectionReason: row.selectionReason,
      modelVersion: row.modelVersion,
      policyVersion: row.policyVersion,
      provenance: row.provenance,
      decidedAt: row.decidedAt.toISOString(),
    };
  }
}
