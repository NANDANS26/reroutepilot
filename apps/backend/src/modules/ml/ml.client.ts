import { logger } from "../../config/logger";
import type {
  MlCustomerIntentInput,
  MlCustomerIntentPrediction,
  MlDecisionRecommendInput,
  MlDecisionRecommendation,
  MlEvaluatedSlotCandidate,
  MlNdrPrediction,
  MlNdrPredictionInput,
  MlRecoveryPrediction,
  MlRecoveryPredictionInput,
  MlScheduleRecommendation,
  MlScheduleRecommendInput,
} from "./ml.types";

export interface MlClientConfig {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Lightweight, fail-safe HTTP client for the Python FastAPI ML inference service.
 * Never throws on service unavailability or timeout; returns null so callers
 * fall back cleanly to existing deterministic/Gemini workflows.
 */
export class MlClient {
  private readonly baseUrl: string | null;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: MlClientConfig = {}) {
    this.baseUrl = config.baseUrl ? config.baseUrl.replace(/\/$/, "") : null;
    this.timeoutMs = config.timeoutMs ?? 1500;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  async predictNdr(
    input: MlNdrPredictionInput,
    correlationId?: string
  ): Promise<MlNdrPrediction | null> {
    if (!this.baseUrl) return null;

    const raw = await this.postJson<Record<string, unknown>>(
      "/predict/ndr",
      {
        brand: input.brand,
        attempt_no: input.attemptNo,
        payment_mode: input.paymentMode,
        cod_amount: input.codAmount,
        city: input.city,
        pincode: input.pincode,
        item_count: input.itemCount ?? 1,
        primary_item_name: input.primaryItemName ?? "Unknown",
        attempted_at: input.attemptedAt,
      },
      correlationId
    );
    if (!raw || typeof raw.predicted_reason !== "string") return null;

    return {
      predictedReason: raw.predicted_reason,
      probabilities: (raw.probabilities as Record<string, number>) ?? {},
      confidence: typeof raw.confidence === "number" ? raw.confidence : 0,
      modelName: String(raw.model_name ?? "unknown"),
      modelVersion: String(raw.model_version ?? "unknown"),
      predictedAt: String(raw.predicted_at ?? new Date().toISOString()),
      note: String(raw.note ?? ""),
    };
  }

  async predictCustomerIntent(
    input: MlCustomerIntentInput,
    correlationId?: string
  ): Promise<MlCustomerIntentPrediction | null> {
    if (!this.baseUrl) return null;

    const raw = await this.postJson<Record<string, unknown>>(
      "/predict/customer-intent",
      {
        message: input.message,
        language_hint: input.languageHint,
        ndr_reason_hint: input.ndrReasonHint,
      },
      correlationId
    );
    if (!raw || typeof raw.predicted_intent !== "string") return null;

    return {
      predictedIntent: raw.predicted_intent,
      score: typeof raw.score === "number" ? raw.score : 0,
      topAlternatives: Array.isArray(raw.top_alternatives)
        ? (raw.top_alternatives as Array<{ intent: string; score: number }>)
        : [],
      requiresClarification: Boolean(raw.requires_clarification),
      detectedScript: String(raw.detected_script ?? "UNKNOWN"),
      modelName: String(raw.model_name ?? "unknown"),
      modelVersion: String(raw.model_version ?? "unknown"),
      predictedAt: String(raw.predicted_at ?? new Date().toISOString()),
      isCalibratedProbability: Boolean(raw.is_calibrated_probability),
    };
  }

  async predictRecovery(
    input: MlRecoveryPredictionInput,
    correlationId?: string
  ): Promise<MlRecoveryPrediction | null> {
    if (!this.baseUrl) return null;
    const raw = await this.postJson<Record<string, unknown>>(
      "/predict/recovery",
      {
        target: input.target,
        brand: input.brand,
        reason_code: input.reasonCode,
        payment_mode: input.paymentMode,
        cod_amount: input.codAmount,
        attempt_no: input.attemptNo,
        city: input.city,
        pincode: input.pincode,
        action_attempted: input.actionAttempted,
        prediction_timestamp: input.predictionTimestamp,
      },
      correlationId
    );
    if (!raw || typeof raw.readiness_status !== "string") return null;
    return {
      targetName: raw.target_name as MlRecoveryPrediction["targetName"],
      score: typeof raw.score === "number" ? raw.score : null,
      modelVersion: String(raw.model_version ?? "unknown"),
      predictionTimestamp: String(raw.prediction_timestamp ?? new Date().toISOString()),
      featureDataVersion: String(raw.feature_data_version ?? "unavailable"),
      readinessStatus: raw.readiness_status === "READY" ? "READY" : "NOT_READY",
      isCalibratedProbability: Boolean(raw.is_calibrated_probability),
      calibrationStatus: String(raw.calibration_status ?? "UNAVAILABLE"),
      dataProvenance: (raw.data_provenance as MlRecoveryPrediction["dataProvenance"]) ?? "OBSERVED",
      reasonCodes: Array.isArray(raw.reason_codes) ? (raw.reason_codes as string[]) : [],
      missingEvidence: Array.isArray(raw.missing_evidence)
        ? (raw.missing_evidence as string[])
        : [],
      note: String(raw.note ?? ""),
    };
  }

  async recommendDecision(
    input: MlDecisionRecommendInput,
    correlationId?: string
  ): Promise<MlDecisionRecommendation | null> {
    if (!this.baseUrl) return null;
    const raw = await this.postJson<Record<string, unknown>>(
      "/recommend/decision",
      {
        context: input.context,
        eligible_actions: input.eligibleActions,
        policy_exclusions: input.policyExclusions,
        authoritative_action: input.authoritativeAction,
        shadow_mode: true,
      },
      correlationId
    );
    if (!raw || typeof raw.readiness_status !== "string") return null;
    return {
      recommendedAction:
        (raw.recommended_action as MlDecisionRecommendation["recommendedAction"]) ?? null,
      actionScores: (raw.action_scores as Record<string, number>) ?? {},
      selectionProbability:
        typeof raw.selection_probability === "number" ? raw.selection_probability : null,
      readinessStatus: raw.readiness_status === "READY" ? "READY" : "NOT_READY",
      shadowMode: Boolean(raw.shadow_mode ?? true),
      matchesAuthoritative:
        typeof raw.matches_authoritative === "boolean" ? raw.matches_authoritative : null,
      recommendedIsEligible:
        typeof raw.recommended_is_eligible === "boolean" ? raw.recommended_is_eligible : null,
      modelVersion: String(raw.model_version ?? "linucb-v1.0.0"),
      policyVersion: String(raw.policy_version ?? "deterministic-policy-v1"),
      contextVersion: "v1",
      dataProvenance:
        (raw.data_provenance as MlDecisionRecommendation["dataProvenance"]) ?? "OBSERVED",
      decidedAt: String(raw.decided_at ?? new Date().toISOString()),
      missingEvidence: Array.isArray(raw.missing_evidence)
        ? (raw.missing_evidence as string[])
        : [],
      note: String(raw.note ?? ""),
    };
  }

  async recommendSchedule(
    input: MlScheduleRecommendInput,
    correlationId?: string
  ): Promise<MlScheduleRecommendation | null> {
    if (!this.baseUrl) return null;
    const raw = await this.postJson<Record<string, unknown>>(
      "/schedule/recommend",
      {
        brand_id: input.brandId,
        pincode: input.pincode,
        pincode_serviceable: input.pincodeServiceable,
        reference_date_ist: input.referenceDateIst,
        preferred_date_ist: input.preferredDateIst,
        preferred_slot: input.preferredSlot,
        holidays_ist: input.holidaysIst ?? [],
        known_capacities: input.knownCapacities ?? [],
        max_window_days: input.maxWindowDays ?? 3,
      },
      correlationId
    );
    if (!raw || !Array.isArray(raw.candidates)) return null;
    const mapCandidate = (c: Record<string, unknown>): MlEvaluatedSlotCandidate => ({
      serviceDateIst: String(c.service_date_ist),
      slot: c.slot as MlEvaluatedSlotCandidate["slot"],
      availabilityStatus:
        c.availability_status as MlEvaluatedSlotCandidate["availabilityStatus"],
      eligibleForTmsValidation: Boolean(c.eligible_for_tms_validation),
      preferenceRank: Number(c.preference_rank ?? 0),
      reasonCodes: Array.isArray(c.reason_codes) ? (c.reason_codes as string[]) : [],
      provenance: (c.provenance as MlEvaluatedSlotCandidate["provenance"]) ?? "OBSERVED",
    });
    return {
      pincode: String(raw.pincode),
      referenceDateIst: String(raw.reference_date_ist),
      rankingMode: "DETERMINISTIC_PREFERENCE_ONLY",
      modelReadiness: raw.model_readiness === "READY" ? "READY" : "NOT_READY",
      requiresCustomerConfirmation: Boolean(raw.requires_customer_confirmation ?? true),
      requiresTmsValidation: Boolean(raw.requires_tms_validation ?? true),
      candidates: (raw.candidates as Record<string, unknown>[]).map(mapCandidate),
      recommendedCandidate: raw.recommended_candidate
        ? mapCandidate(raw.recommended_candidate as Record<string, unknown>)
        : null,
      generatedAt: String(raw.generated_at ?? new Date().toISOString()),
      note: String(raw.note ?? ""),
    };
  }

  async getReadinessDiagnostics(
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.getJson<Record<string, unknown>>("/diagnostics/readiness", correlationId);
  }

  async predictSimulatedRecovery(
    input: {
      brand?: string;
      ndrReason: string;
      paymentMode: "COD" | "PREPAID";
      codAmount?: number;
      attemptNo?: number;
      priorEventCount?: number;
      city?: string;
      pincode?: string;
      recoveryAction?: string;
      hourIst?: number;
      dowIst?: number;
    },
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.postJson<Record<string, unknown>>(
      "/predict/recovery/simulate",
      {
        brand: input.brand ?? "DEMO_APPAREL",
        ndr_reason: input.ndrReason,
        payment_mode: input.paymentMode,
        cod_amount: input.codAmount ?? 999,
        attempt_no: input.attemptNo ?? 1,
        prior_event_count: input.priorEventCount ?? 0,
        city: input.city ?? "Bengaluru",
        pincode: input.pincode ?? "560001",
        recovery_action: input.recoveryAction ?? "SCHEDULE_REATTEMPT",
        hour_ist: input.hourIst ?? 14,
        dow_ist: input.dowIst ?? 1,
      },
      correlationId
    );
  }

  async getBanditSimulationState(
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.getJson<Record<string, unknown>>("/bandit/simulate/state", correlationId);
  }

  async stepBanditSimulation(
    input: {
      scenario: string;
      ndrReason?: string;
      paymentMode?: "COD" | "PREPAID";
      attemptNo?: number;
      customerEngaged?: boolean;
      requestedSunday?: boolean;
      optedOut?: boolean;
      humanSupportRequested?: boolean;
      city?: string;
      hourIst?: number;
      dowIst?: number;
      seed?: number;
    },
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.postJson<Record<string, unknown>>(
      "/bandit/simulate/step",
      {
        scenario: input.scenario,
        ndr_reason: input.ndrReason,
        payment_mode: input.paymentMode ?? "COD",
        attempt_no: input.attemptNo ?? 1,
        customer_engaged: input.customerEngaged ?? true,
        requested_sunday: input.requestedSunday ?? false,
        opted_out: input.optedOut ?? false,
        human_support_requested: input.humanSupportRequested ?? false,
        city: input.city ?? "Bengaluru",
        hour_ist: input.hourIst ?? 14,
        dow_ist: input.dowIst ?? 1,
        seed: input.seed,
      },
      correlationId
    );
  }

  async batchBanditSimulation(
    input: { nSteps?: number; seed?: number } = {},
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.postJson<Record<string, unknown>>(
      "/bandit/simulate/batch",
      {
        n_steps: input.nSteps ?? 25,
        seed: input.seed ?? 42,
      },
      correlationId
    );
  }

  async runEndToEndSimulation(
    input: { nScenarios?: number; seed?: number } = {},
    correlationId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.baseUrl) return null;
    return this.postJson<Record<string, unknown>>(
      "/simulation/run",
      {
        n_scenarios: input.nScenarios ?? 11,
        seed: input.seed ?? 42,
      },
      correlationId
    );
  }

  private async getJson<T>(path: string, correlationId?: string): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
        headers: correlationId ? { "X-Request-Id": correlationId } : undefined,
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async postJson<T>(
    path: string,
    body: Record<string, unknown>,
    correlationId?: string
  ): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(correlationId ? { "X-Request-Id": correlationId } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        logger.warn(
          { correlationId, path, statusCode: res.status },
          "ml_service_non_ok_fallback"
        );
        return null;
      }

      return (await res.json()) as T;
    } catch (error) {
      logger.warn(
        {
          correlationId,
          path,
          errorName: error instanceof Error ? error.name : "UnknownError",
        },
        "ml_service_unavailable_fallback"
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
