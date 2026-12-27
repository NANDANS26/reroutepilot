import { randomUUID } from "node:crypto";
import {
  DataProvenance,
  RecoveryActionCode,
  RecoveryOutcomeType,
  RewardStatus,
} from "@prisma/client";
import type {
  MlClient,
  MlDecisionContextV1,
  MlDecisionRecommendation,
} from "../ml";
import {
  evaluateActionEligibility,
  type PolicyEligibilityInput,
  type PolicyExclusionRecord,
} from "./decision-registry";

export const REWARD_DEFINITION_VERSION = "reward-v3";
export const POLICY_VERSION = "deterministic-policy-v1";

export interface RewardComputationInput {
  customerSilent?: boolean;
  customerOptedOut?: boolean;
  customerRefused?: boolean;
  tmsExecutionFailed?: boolean;
  humanOverridden?: boolean;
  customerEngaged?: boolean;
  actionAccepted?: boolean;
  verifiedOutcome?: RecoveryOutcomeType;
  avoidedRtoVerified?: boolean;
  operationalCost?: number;
  policyViolation?: boolean;
}

export interface RewardComputationResult {
  rewardVersion: string;
  rewardStatus: RewardStatus;
  deliveryReward: number;
  engagementReward: number;
  acceptanceReward: number;
  avoidedRtoReward: number;
  operationalCost: number;
  policyPenalty: number;
  totalReward: number;
}

/**
 * Transparent, verified-outcome reward attribution (reward-v3):
 * - Verified DELIVERED: +1.0
 * - Verified completed RTO: -0.5
 * - Policy violation: -1.0 (never reward policy violations)
 * - Customer refusal: -0.2
 * - Customer opt-out: 0 (tracked as compliance/preference signal, not failed recovery)
 * - Human override: 0 (tracked as override metadata, not penalized as a bad decision)
 * - TMS execution failure: 0 (infrastructure failure, excluded from bandit learning)
 * - Missing/Unknown outcome or customer silence: 0 (PENDING / NOT_APPLICABLE_SILENCE)
 * - Never awards positive reward merely because a customer replied or selected a slot.
 */
export function computeRewardComponents(
  input: RewardComputationInput
): RewardComputationResult {
  if (input.customerSilent) {
    return {
      rewardVersion: REWARD_DEFINITION_VERSION,
      rewardStatus: RewardStatus.NOT_APPLICABLE_SILENCE,
      deliveryReward: 0,
      engagementReward: 0,
      acceptanceReward: 0,
      avoidedRtoReward: 0,
      operationalCost: 0,
      policyPenalty: 0,
      totalReward: 0,
    };
  }

  const hasTerminalOrSafetySignal =
    input.verifiedOutcome === RecoveryOutcomeType.DELIVERED ||
    input.verifiedOutcome === RecoveryOutcomeType.RTO ||
    Boolean(input.customerOptedOut) ||
    Boolean(input.customerRefused) ||
    Boolean(input.policyViolation);

  if (
    !hasTerminalOrSafetySignal &&
    (input.verifiedOutcome === undefined ||
      input.verifiedOutcome === RecoveryOutcomeType.UNKNOWN ||
      input.verifiedOutcome === RecoveryOutcomeType.UNRESOLVED ||
      input.verifiedOutcome === RecoveryOutcomeType.REATTEMPT_SCHEDULED ||
      input.verifiedOutcome === RecoveryOutcomeType.CUSTOMER_ENGAGED ||
      input.verifiedOutcome === RecoveryOutcomeType.ACTION_ACCEPTED)
  ) {
    return {
      rewardVersion: REWARD_DEFINITION_VERSION,
      rewardStatus: RewardStatus.PENDING,
      deliveryReward: 0,
      engagementReward: 0,
      acceptanceReward: 0,
      avoidedRtoReward: 0,
      operationalCost: 0,
      policyPenalty: 0,
      totalReward: 0,
    };
  }

  let deliveryReward = 0;
  if (input.verifiedOutcome === RecoveryOutcomeType.DELIVERED) deliveryReward = 1.0;
  else if (input.verifiedOutcome === RecoveryOutcomeType.RTO) deliveryReward = -0.5;

  const engagementReward = 0; // Never reward mere customer reply
  const acceptanceReward = 0; // Never reward mere slot selection / acceptance
  const avoidedRtoReward = input.avoidedRtoVerified ? 0.3 : 0.0;
  const operationalCost = Math.max(0, input.operationalCost ?? 0);

  let policyPenalty = 0;
  if (input.customerRefused) policyPenalty += 0.2;
  if (input.policyViolation) policyPenalty += 1.0;

  const totalReward = Number(
    (deliveryReward + avoidedRtoReward - operationalCost - policyPenalty).toFixed(4)
  );

  return {
    rewardVersion: REWARD_DEFINITION_VERSION,
    rewardStatus: RewardStatus.COMPUTED,
    deliveryReward,
    engagementReward,
    acceptanceReward,
    avoidedRtoReward,
    operationalCost: Number(operationalCost.toFixed(4)),
    policyPenalty: Number(policyPenalty.toFixed(4)),
    totalReward,
  };
}

export interface ShadowDecisionRecord {
  decisionId: string;
  brandId: string;
  shipmentId: string;
  ndrEventId?: string;
  conversationId?: string;
  contextVersion: "v1";
  contextSnapshot: MlDecisionContextV1;
  eligibleActions: RecoveryActionCode[];
  policyExclusions: PolicyExclusionRecord[];
  authoritativeAction: RecoveryActionCode;
  executedAction?: RecoveryActionCode;
  executedAt?: string;
  executionStatus?: string;
  humanOverridden: boolean;
  overrideReason?: string;
  shadowRecommendedAction: RecoveryActionCode | null;
  shadowActionEligible: boolean | null;
  shadowReadinessStatus: string;
  selectionProbability: number | null;
  selectionReason: string;
  modelVersion: string;
  policyVersion: string;
  provenance: DataProvenance;
  decidedAt: string;
}

export interface DelayedRewardAttributionResult {
  status:
    | "ATTRIBUTED"
    | "DUPLICATE"
    | "NOT_FOUND"
    | "PENDING_OUTCOME"
    | "UNRESOLVED_NO_EXECUTED_DECISION";
  decisionId?: string;
  reward?: RewardComputationResult;
}

export interface DecisionLogSink {
  appendDecisionLog(record: ShadowDecisionRecord): Promise<void>;
  updateExecution?(
    decisionId: string,
    patch: {
      executedAction: RecoveryActionCode;
      executedAt: string;
      executionStatus: string;
      humanOverridden: boolean;
      overrideReason?: string;
    }
  ): Promise<boolean>;
  findDecision?(decisionId: string): Promise<ShadowDecisionRecord | null>;
  findLatestExecutedDecisionForShipment?(
    shipmentId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null>;
  findLatestDecisionForConversation?(
    conversationId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null>;
  saveRewardAttribution?(
    decisionId: string,
    outcomeEventId: string | undefined,
    reward: RewardComputationResult
  ): Promise<"SAVED" | "DUPLICATE">;
}

export class InMemoryDecisionLogSink implements DecisionLogSink {
  public readonly logs: ShadowDecisionRecord[] = [];
  public readonly rewards = new Map<string, RewardComputationResult>();

  async appendDecisionLog(record: ShadowDecisionRecord): Promise<void> {
    if (!this.logs.some((l) => l.decisionId === record.decisionId)) {
      this.logs.push(record);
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
    const found = this.logs.find((l) => l.decisionId === decisionId);
    if (!found || found.executionStatus) return false;
    found.executedAction = patch.executedAction;
    found.executedAt = patch.executedAt;
    found.executionStatus = patch.executionStatus;
    found.humanOverridden = patch.humanOverridden;
    found.overrideReason = patch.overrideReason;
    return true;
  }

  async findDecision(decisionId: string): Promise<ShadowDecisionRecord | null> {
    return this.logs.find((l) => l.decisionId === decisionId) ?? null;
  }

  async findLatestExecutedDecisionForShipment(
    shipmentId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null> {
    const matching = this.logs.filter(
      (l) =>
        l.shipmentId === shipmentId &&
        l.brandId === brandId &&
        Boolean(l.executedAction) &&
        (l.executionStatus === "SUCCEEDED" || l.executionStatus === "OVERRIDDEN")
    );
    return matching.length > 0 ? matching[matching.length - 1]! : null;
  }

  async findLatestDecisionForConversation(
    conversationId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null> {
    const matching = this.logs.filter(
      (l) => l.conversationId === conversationId && l.brandId === brandId
    );
    return matching.length > 0 ? matching[matching.length - 1]! : null;
  }

  async saveRewardAttribution(
    decisionId: string,
    _outcomeEventId: string | undefined,
    reward: RewardComputationResult
  ): Promise<"SAVED" | "DUPLICATE"> {
    const key = `${decisionId}:${reward.rewardVersion}`;
    if (this.rewards.has(key)) {
      return "DUPLICATE";
    }
    this.rewards.set(key, reward);
    return "SAVED";
  }
}

export class DecisionShadowService {
  constructor(
    private readonly sink: DecisionLogSink,
    private readonly mlClient?: MlClient
  ) {}

  async evaluateAndLogShadowDecision(params: {
    decisionId?: string;
    brandId: string;
    shipmentId: string;
    ndrEventId?: string;
    conversationId?: string;
    policyInput: PolicyEligibilityInput;
    context: MlDecisionContextV1;
    authoritativeAction: RecoveryActionCode;
    selectionReason: string;
    correlationId?: string;
  }): Promise<ShadowDecisionRecord> {
    const { eligibleActions, exclusions } = evaluateActionEligibility(params.policyInput);

    let mlRec: MlDecisionRecommendation | null = null;
    if (this.mlClient && eligibleActions.length > 0) {
      mlRec = await this.mlClient.recommendDecision(
        {
          context: params.context,
          eligibleActions,
          policyExclusions: exclusions,
          authoritativeAction: params.authoritativeAction,
        },
        params.correlationId
      );
    }

    const record: ShadowDecisionRecord = {
      decisionId: params.decisionId ?? randomUUID(),
      brandId: params.brandId,
      shipmentId: params.shipmentId,
      ndrEventId: params.ndrEventId,
      conversationId: params.conversationId,
      contextVersion: "v1",
      contextSnapshot: params.context,
      eligibleActions,
      policyExclusions: exclusions,
      authoritativeAction: params.authoritativeAction,
      humanOverridden: false,
      shadowRecommendedAction: mlRec?.recommendedAction ?? null,
      shadowActionEligible:
        mlRec?.recommendedAction !== null && mlRec?.recommendedAction !== undefined
          ? eligibleActions.includes(mlRec.recommendedAction)
          : null,
      shadowReadinessStatus: mlRec?.readinessStatus ?? "NOT_READY",
      selectionProbability: mlRec?.selectionProbability ?? null,
      selectionReason: params.selectionReason,
      modelVersion: mlRec?.modelVersion ?? "linucb-untrained-v0",
      policyVersion: POLICY_VERSION,
      provenance: DataProvenance.OBSERVED,
      decidedAt: new Date().toISOString(),
    };

    await this.sink.appendDecisionLog(record);
    return record;
  }

  async recordActionExecution(params: {
    decisionId: string;
    executedAction: RecoveryActionCode;
    executionStatus: "SUCCEEDED" | "FAILED" | "OVERRIDDEN";
    humanOverridden?: boolean;
    overrideReason?: string;
  }): Promise<boolean> {
    if (!this.sink.updateExecution) return false;
    return this.sink.updateExecution(params.decisionId, {
      executedAction: params.executedAction,
      executedAt: new Date().toISOString(),
      executionStatus: params.executionStatus,
      humanOverridden: Boolean(params.humanOverridden),
      overrideReason: params.overrideReason,
    });
  }

  async attributeDelayedOutcomeReward(params: {
    decisionId: string;
    outcomeEventId?: string;
    rewardInput: RewardComputationInput;
  }): Promise<DelayedRewardAttributionResult> {
    if (!this.sink.findDecision || !this.sink.saveRewardAttribution) {
      return { status: "NOT_FOUND" };
    }
    const decision = await this.sink.findDecision(params.decisionId);
    if (!decision) {
      return { status: "NOT_FOUND" };
    }
    const reward = computeRewardComponents({
      ...params.rewardInput,
      humanOverridden: params.rewardInput.humanOverridden ?? decision.humanOverridden,
    });
    if (reward.rewardStatus === RewardStatus.PENDING) {
      return { status: "PENDING_OUTCOME", reward };
    }
    const saved = await this.sink.saveRewardAttribution(
      params.decisionId,
      params.outcomeEventId,
      reward
    );
    return {
      status: saved === "DUPLICATE" ? "DUPLICATE" : "ATTRIBUTED",
      decisionId: params.decisionId,
      reward,
    };
  }

  async findLatestDecisionForConversation(
    conversationId: string,
    brandId: string
  ): Promise<ShadowDecisionRecord | null> {
    if (!this.sink.findLatestDecisionForConversation) return null;
    return this.sink.findLatestDecisionForConversation(conversationId, brandId);
  }

  async attributeShipmentOutcomeReward(params: {
    shipmentId: string;
    brandId: string;
    ndrEventId?: string;
    outcomeEventId?: string;
    outcomeType: RecoveryOutcomeType;
    occurredAt: Date;
  }): Promise<DelayedRewardAttributionResult> {
    if (!this.sink.findLatestExecutedDecisionForShipment) {
      return { status: "UNRESOLVED_NO_EXECUTED_DECISION" };
    }
    const decision = await this.sink.findLatestExecutedDecisionForShipment(
      params.shipmentId,
      params.brandId
    );
    if (!decision || decision.executionStatus !== "SUCCEEDED") {
      return { status: "UNRESOLVED_NO_EXECUTED_DECISION" };
    }
    if (
      params.ndrEventId &&
      decision.ndrEventId &&
      params.ndrEventId !== decision.ndrEventId
    ) {
      return { status: "UNRESOLVED_NO_EXECUTED_DECISION" };
    }
    if (decision.executedAt && params.occurredAt.getTime() < Date.parse(decision.executedAt)) {
      return { status: "UNRESOLVED_NO_EXECUTED_DECISION" };
    }
    return this.attributeDelayedOutcomeReward({
      decisionId: decision.decisionId,
      outcomeEventId: params.outcomeEventId,
      rewardInput: {
        verifiedOutcome: params.outcomeType,
        humanOverridden: decision.humanOverridden,
      },
    });
  }
}
