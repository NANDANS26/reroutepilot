export type DataProvenance = "OBSERVED" | "INFERRED" | "SIMULATED";
export type ModelReadinessStatus = "READY" | "NOT_READY";

export type RecoveryTargetName =
  | "CUSTOMER_ENGAGED"
  | "ACTION_ACCEPTED"
  | "DELIVERED_AFTER_ACTION"
  | "RTO";

export type RecoveryActionCode =
  | "REQUEST_ADDRESS_CONFIRMATION"
  | "OFFER_REATTEMPT"
  | "OFFER_DELIVERY_SLOT"
  | "OFFER_REDIRECT"
  | "REQUEST_PREPAID_CONFIRMATION"
  | "HUMAN_REVIEW";

export interface MlNdrPredictionInput {
  brand: string;
  attemptNo: number;
  paymentMode: "COD" | "PREPAID";
  codAmount: number;
  city: string;
  pincode: string;
  itemCount?: number;
  primaryItemName?: string;
  attemptedAt?: string;
}

export interface MlNdrPrediction {
  predictedReason: string;
  probabilities: Record<string, number>;
  confidence: number;
  modelName: string;
  modelVersion: string;
  predictedAt: string;
  note: string;
}

export interface MlCustomerIntentInput {
  message: string;
  languageHint?: "EN" | "HI" | "HINGLISH" | "TA" | "UNKNOWN";
  ndrReasonHint?: string;
}

export interface MlCustomerIntentPrediction {
  predictedIntent: string;
  score: number;
  topAlternatives: Array<{ intent: string; score: number }>;
  requiresClarification: boolean;
  detectedScript: string;
  modelName: string;
  modelVersion: string;
  predictedAt: string;
  isCalibratedProbability: boolean;
}

export interface MlRecoveryPredictionInput {
  target: RecoveryTargetName;
  brand: string;
  reasonCode: string;
  paymentMode: "COD" | "PREPAID";
  codAmount: number;
  attemptNo: number;
  city: string;
  pincode: string;
  actionAttempted?: string;
  predictionTimestamp?: string;
}

export interface MlRecoveryPrediction {
  targetName: RecoveryTargetName;
  score: number | null;
  modelVersion: string;
  predictionTimestamp: string;
  featureDataVersion: string;
  readinessStatus: ModelReadinessStatus;
  isCalibratedProbability: boolean;
  calibrationStatus: string;
  dataProvenance: DataProvenance;
  reasonCodes: string[];
  missingEvidence: string[];
  note: string;
}

export interface MlDecisionContextV1 {
  context_version: "v1";
  brand_id: string;
  ndr_reason: string;
  payment_mode: "COD" | "PREPAID";
  attempt_no: number;
  customer_intent?: string;
  customer_engaged: boolean;
  pincode_prefix2: string;
  city: string;
  hour_ist: number;
  dow_ist: number;
  previous_actions: RecoveryActionCode[];
  verified_delivered_history_count: number;
  verified_rto_history_count: number;
}

export interface MlDecisionRecommendInput {
  context: MlDecisionContextV1;
  eligibleActions: RecoveryActionCode[];
  policyExclusions: Array<{ action: RecoveryActionCode; reason: string }>;
  authoritativeAction: RecoveryActionCode;
}

export interface MlDecisionRecommendation {
  recommendedAction: RecoveryActionCode | null;
  actionScores: Record<string, number>;
  selectionProbability: number | null;
  readinessStatus: ModelReadinessStatus;
  shadowMode: boolean;
  matchesAuthoritative: boolean | null;
  recommendedIsEligible: boolean | null;
  modelVersion: string;
  policyVersion: string;
  contextVersion: "v1";
  dataProvenance: DataProvenance;
  decidedAt: string;
  missingEvidence: string[];
  note: string;
}

export type DeliverySlotLiteral = "MORNING" | "AFTERNOON" | "EVENING";

export interface MlScheduleRecommendInput {
  brandId: string;
  pincode: string;
  pincodeServiceable?: boolean;
  referenceDateIst?: string;
  preferredDateIst?: string;
  preferredSlot?: DeliverySlotLiteral;
  holidaysIst?: string[];
  knownCapacities?: Array<{
    service_date_ist: string;
    slot: DeliverySlotLiteral;
    total_capacity?: number;
    assigned_count: number;
    is_verified: boolean;
    provenance: DataProvenance;
    source_system: string;
  }>;
  maxWindowDays?: number;
}

export interface MlEvaluatedSlotCandidate {
  serviceDateIst: string;
  slot: DeliverySlotLiteral;
  availabilityStatus:
    | "AVAILABLE"
    | "FULL"
    | "CLOSED"
    | "SUNDAY_EXCLUDED"
    | "HOLIDAY_EXCLUDED"
    | "NEEDS_TMS_VALIDATION"
    | "UNKNOWN";
  eligibleForTmsValidation: boolean;
  preferenceRank: number;
  reasonCodes: string[];
  provenance: DataProvenance;
}

export interface MlScheduleRecommendation {
  pincode: string;
  referenceDateIst: string;
  rankingMode: "DETERMINISTIC_PREFERENCE_ONLY";
  modelReadiness: ModelReadinessStatus;
  requiresCustomerConfirmation: boolean;
  requiresTmsValidation: boolean;
  candidates: MlEvaluatedSlotCandidate[];
  recommendedCandidate: MlEvaluatedSlotCandidate | null;
  generatedAt: string;
  note: string;
}
