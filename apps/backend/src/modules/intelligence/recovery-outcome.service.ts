import {
  DataProvenance,
  OutcomeVerificationStatus,
  RecoveryActionCode,
  RecoveryOutcomeType,
} from "@prisma/client";
import type {
  MlClient,
  MlRecoveryPrediction,
  MlRecoveryPredictionInput,
} from "../ml";

export interface OutcomeEventInput {
  idempotencyKey: string;
  brandId: string;
  shipmentId: string;
  ndrEventId?: string;
  conversationId?: string;
  outcomeType: RecoveryOutcomeType;
  verificationStatus: OutcomeVerificationStatus;
  provenance: DataProvenance;
  sourceSystem: string;
  sourceEventRef?: string;
  actionAttempted?: RecoveryActionCode;
  actionTimestamp?: Date;
  occurredAt: Date;
  metadata?: Record<string, unknown>;
}

export interface ShipmentOutcomeSnapshot {
  brandId: string;
  shipmentId: string;
  customerEngaged: boolean;
  actionAccepted: boolean;
  reattemptScheduled: boolean;
  deliveredConfirmed: boolean;
  rtoConfirmed: boolean;
  currentOutcome: RecoveryOutcomeType;
  verificationStatus: OutcomeVerificationStatus;
  provenance: DataProvenance;
  hasConflict: boolean;
  lastActionAttempted?: RecoveryActionCode;
  lastActionAt?: Date;
  resolvedAt?: Date;
}

export interface OutcomeIngestionResult {
  status: "ACCEPTED" | "DUPLICATE" | "CONFLICT" | "REJECTED";
  state?: ShipmentOutcomeSnapshot;
  reason?: string;
}

export interface OutcomePersistenceAdapter {
  findEventByIdempotencyKey(key: string): Promise<OutcomeEventInput | null>;
  getShipmentState(shipmentId: string): Promise<ShipmentOutcomeSnapshot | null>;
  saveEventAndState(
    event: OutcomeEventInput,
    state: ShipmentOutcomeSnapshot,
    isConflicting: boolean,
    conflictReason?: string
  ): Promise<void>;
  recordIngestionError(err: {
    brandId?: string;
    sourceSystem: string;
    idempotencyKey?: string;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
}

export class InMemoryOutcomePersistenceAdapter implements OutcomePersistenceAdapter {
  private readonly events = new Map<string, OutcomeEventInput>();
  private readonly states = new Map<string, ShipmentOutcomeSnapshot>();
  public readonly errors: Array<{
    brandId?: string;
    sourceSystem: string;
    idempotencyKey?: string;
    errorCode: string;
    errorMessage: string;
  }> = [];
  public readonly history: Array<{ event: OutcomeEventInput; isConflicting: boolean }> = [];

  async findEventByIdempotencyKey(key: string): Promise<OutcomeEventInput | null> {
    return this.events.get(key) ?? null;
  }

  async getShipmentState(shipmentId: string): Promise<ShipmentOutcomeSnapshot | null> {
    return this.states.get(shipmentId) ?? null;
  }

  async saveEventAndState(
    event: OutcomeEventInput,
    state: ShipmentOutcomeSnapshot,
    isConflicting: boolean
  ): Promise<void> {
    this.events.set(event.idempotencyKey, event);
    this.states.set(event.shipmentId, state);
    this.history.push({ event, isConflicting });
  }

  async recordIngestionError(err: {
    brandId?: string;
    sourceSystem: string;
    idempotencyKey?: string;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    this.errors.push(err);
  }
}

export class RecoveryOutcomeService {
  constructor(
    private readonly store: OutcomePersistenceAdapter,
    private readonly mlClient?: MlClient
  ) {}

  async ingestOutcomeEvent(input: OutcomeEventInput): Promise<OutcomeIngestionResult> {
    const existing = await this.store.findEventByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      const currentState = await this.store.getShipmentState(input.shipmentId);
      return {
        status: "DUPLICATE",
        state: currentState ?? undefined,
        reason: "Duplicate idempotencyKey.",
      };
    }

    if (input.actionTimestamp && input.occurredAt < input.actionTimestamp) {
      const reason = "occurredAt cannot precede actionTimestamp.";
      await this.store.recordIngestionError({
        brandId: input.brandId,
        sourceSystem: input.sourceSystem,
        idempotencyKey: input.idempotencyKey,
        errorCode: "INVALID_TIMESTAMP_ORDER",
        errorMessage: reason,
      });
      return { status: "REJECTED", reason };
    }

    // Only verified TMS events may establish DELIVERED or RTO
    if (
      input.outcomeType === RecoveryOutcomeType.DELIVERED ||
      input.outcomeType === RecoveryOutcomeType.RTO
    ) {
      const isTmsVerified =
        input.verificationStatus === OutcomeVerificationStatus.VERIFIED &&
        input.sourceSystem.toUpperCase().startsWith("TMS");
      if (!isTmsVerified) {
        const reason = `${input.outcomeType} requires VERIFIED TMS source.`;
        await this.store.recordIngestionError({
          brandId: input.brandId,
          sourceSystem: input.sourceSystem,
          idempotencyKey: input.idempotencyKey,
          errorCode: "UNVERIFIED_TERMINAL_OUTCOME",
          errorMessage: reason,
        });
        return { status: "REJECTED", reason };
      }
    }

    const prev = await this.store.getShipmentState(input.shipmentId);
    if (prev && prev.brandId !== input.brandId) {
      const reason = "Brand mismatch for shipment outcome.";
      await this.store.recordIngestionError({
        brandId: input.brandId,
        sourceSystem: input.sourceSystem,
        idempotencyKey: input.idempotencyKey,
        errorCode: "TENANT_MISMATCH",
        errorMessage: reason,
      });
      return { status: "REJECTED", reason };
    }

    const state: ShipmentOutcomeSnapshot = prev
      ? { ...prev }
      : {
          brandId: input.brandId,
          shipmentId: input.shipmentId,
          customerEngaged: false,
          actionAccepted: false,
          reattemptScheduled: false,
          deliveredConfirmed: false,
          rtoConfirmed: false,
          currentOutcome: RecoveryOutcomeType.UNKNOWN,
          verificationStatus: OutcomeVerificationStatus.UNVERIFIED,
          provenance: input.provenance,
          hasConflict: false,
        };

    let conflictReason: string | undefined;
    if (input.outcomeType === RecoveryOutcomeType.DELIVERED && state.rtoConfirmed) {
      conflictReason = "DELIVERED received after verified RTO.";
    } else if (input.outcomeType === RecoveryOutcomeType.RTO && state.deliveredConfirmed) {
      conflictReason = "RTO received after verified DELIVERED.";
    }

    if (conflictReason) {
      state.hasConflict = true;
      state.verificationStatus = OutcomeVerificationStatus.CONFLICTING;
      await this.store.saveEventAndState(input, state, true, conflictReason);
      await this.store.recordIngestionError({
        brandId: input.brandId,
        sourceSystem: input.sourceSystem,
        idempotencyKey: input.idempotencyKey,
        errorCode: "CONFLICTING_OUTCOME",
        errorMessage: conflictReason,
      });
      return { status: "CONFLICT", state, reason: conflictReason };
    }

    if (input.actionAttempted) {
      state.lastActionAttempted = input.actionAttempted;
      state.lastActionAt = input.actionTimestamp ?? input.occurredAt;
    }

    switch (input.outcomeType) {
      case RecoveryOutcomeType.CUSTOMER_ENGAGED:
        state.customerEngaged = true;
        if (
          state.currentOutcome === RecoveryOutcomeType.UNKNOWN ||
          state.currentOutcome === RecoveryOutcomeType.UNRESOLVED
        ) {
          state.currentOutcome = RecoveryOutcomeType.CUSTOMER_ENGAGED;
        }
        break;
      case RecoveryOutcomeType.ACTION_ACCEPTED:
        state.actionAccepted = true;
        if (
          state.currentOutcome === RecoveryOutcomeType.UNKNOWN ||
          state.currentOutcome === RecoveryOutcomeType.UNRESOLVED ||
          state.currentOutcome === RecoveryOutcomeType.CUSTOMER_ENGAGED
        ) {
          state.currentOutcome = RecoveryOutcomeType.ACTION_ACCEPTED;
        }
        break;
      case RecoveryOutcomeType.REATTEMPT_SCHEDULED:
        // Never mark REATTEMPT_SCHEDULED as DELIVERED
        state.reattemptScheduled = true;
        if (!state.deliveredConfirmed && !state.rtoConfirmed) {
          state.currentOutcome = RecoveryOutcomeType.REATTEMPT_SCHEDULED;
        }
        break;
      case RecoveryOutcomeType.DELIVERED:
        state.deliveredConfirmed = true;
        state.currentOutcome = RecoveryOutcomeType.DELIVERED;
        state.verificationStatus = OutcomeVerificationStatus.VERIFIED;
        state.resolvedAt = input.occurredAt;
        break;
      case RecoveryOutcomeType.RTO:
        state.rtoConfirmed = true;
        state.currentOutcome = RecoveryOutcomeType.RTO;
        state.verificationStatus = OutcomeVerificationStatus.VERIFIED;
        state.resolvedAt = input.occurredAt;
        break;
      case RecoveryOutcomeType.UNRESOLVED:
      case RecoveryOutcomeType.UNKNOWN:
        if (!state.deliveredConfirmed && !state.rtoConfirmed) {
          state.currentOutcome = input.outcomeType;
        }
        break;
    }

    await this.store.saveEventAndState(input, state, false);
    return { status: "ACCEPTED", state };
  }

  async predictRecoverySafely(
    input: MlRecoveryPredictionInput,
    correlationId?: string
  ): Promise<MlRecoveryPrediction> {
    const mlRes = this.mlClient
      ? await this.mlClient.predictRecovery(input, correlationId)
      : null;
    if (mlRes) {
      return mlRes;
    }
    return {
      targetName: input.target,
      score: null,
      modelVersion: "recovery-untrained-v0",
      predictionTimestamp: input.predictionTimestamp ?? new Date().toISOString(),
      featureDataVersion: "unavailable",
      readinessStatus: "NOT_READY",
      isCalibratedProbability: false,
      calibrationStatus: "UNAVAILABLE",
      dataProvenance: "OBSERVED",
      reasonCodes: ["ML_SERVICE_UNAVAILABLE_OR_NOT_READY"],
      missingEvidence: [
        "No verified OBSERVED recovery outcome model available.",
      ],
      note: "Safe NOT_READY fallback; deterministic workflow remains authoritative.",
    };
  }
}
