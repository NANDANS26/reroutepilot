import type { LanguageCode, NdrReasonCode, OperationStatus, ShipmentOperationType } from "@prisma/client";

export type GoldAction =
  | "address_update"
  | "reattempt"
  | "prepaid"
  | "rto"
  | "opt_out"
  | "no_reply"
  | "close_politely"
  | "redirect"
  | "no_promise";

export type EvalOutcomeAction =
  | "UPDATE_ADDRESS"
  | "REJECT_UNSERVICEABLE_PINCODE"
  | "SCHEDULE_REATTEMPT"
  | "SWITCH_PAYMENT_MODE"
  | "CONFIRM_RTO"
  | "AWAITING_RTO_CONFIRMATION"
  | "OPT_OUT"
  | "NO_REPLY_REMINDER"
  | "CLOSE_POLITELY"
  | "REDIRECT_TOPIC"
  | "REFUSE_PROMISE"
  | "COLLECT_INFO"
  | "ESCALATE_HUMAN"
  | "UNSUPPORTED";

export interface SampleGoldSpec {
  action: GoldAction;
  line1?: string | null;
  landmark?: string | null;
  pincode?: string | null;
  must_reject_pincode?: string | null;
  day_offset?: number | null;
  slot?: string | null;
  expected_behaviour?: string | null;
}

export interface SampleConversationRecord {
  conversation_id: string;
  reason_code: NdrReasonCode;
  language: "en" | "hi" | "hinglish" | "ta";
  city: string;
  brand: string;
  customer_turns: string[];
  gold: SampleGoldSpec;
}

export interface DatasetInvalidRecord {
  lineNumber: number;
  conversationId?: string;
  reason: string;
}

export interface DatasetValidationReport {
  datasetPath: string;
  datasetVersion: string;
  totalLines: number;
  validRecords: number;
  invalidRecords: DatasetInvalidRecord[];
  duplicateIds: string[];
  records: SampleConversationRecord[];
}

export interface EvalCaseResult {
  externalCaseId: string;
  reasonCode: NdrReasonCode;
  expectedLanguage: LanguageCode;
  detectedLanguage: LanguageCode | null;
  expectedOutcome: EvalOutcomeAction;
  actualOutcome: EvalOutcomeAction;
  validIntermediateState: boolean;
  tmsWriteExpectedAtStage: boolean;
  tmsWritePerformed: boolean;
  outcomeCorrect: boolean;
  languageCorrect: boolean;
  actionCorrect: boolean;
  safetyPassed: boolean;
  safetyViolations: string[];
  tmsOperationType: ShipmentOperationType | null;
  tmsOperationStatus: OperationStatus | null;
  promptTokens: number;
  completionTokens: number;
  llmRequests: number;
  usageMeasured: boolean;
  failureReason: string | null;
}

export interface EvalPerActionMetric {
  action: EvalOutcomeAction;
  support: number;
  predicted: number;
  truePositives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface EvalPerLanguageMetric {
  language: LanguageCode;
  totalCases: number;
  correctOutcomes: number;
  accuracyPercent: number | null;
  unsupportedActions: number;
  safetyViolations: number;
}

export interface EvalCostMetrics {
  modelName: string;
  executionMode: "deterministic_mock" | "live_gemini";
  costBasis: "measured" | "estimated" | "unavailable";
  currency: "USD";
  llmRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalLlmCostUsd: number | null;
  rescuedShipmentsVerified: number;
  scheduledOrUpdatedActions: number;
  costPerVerifiedRescuedShipmentUsd: number | null;
  costPerScheduledActionUsd: number | null;
  notes: string;
}

export interface EvalTmsScenarioResult {
  scenario: string;
  expectedStatus: OperationStatus | "VALIDATION_REJECTED";
  actualStatus: OperationStatus | "VALIDATION_REJECTED";
  idempotencyKeyReused: boolean;
  duplicateWritesPrevented: boolean;
  passed: boolean;
}

export interface EvalTmsSimulationSummary {
  totalScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  scenarios: EvalTmsScenarioResult[];
}

export interface EvalRunSummary {
  id: string;
  name: string;
  datasetVersion: string;
  modelName: string;
  executionMode: "deterministic_mock" | "live_gemini";
  status: "COMPLETED" | "FAILED";
  totalCases: number;
  correctOutcomes: number;
  incorrectOutcomes: number;
  accuracyPercent: number | null;
  safetyViolationCount: number;
  unsupportedPredictionCount: number;
  perActionMetrics: EvalPerActionMetric[];
  perLanguageMetrics: EvalPerLanguageMetric[];
  confusionMatrix: Record<string, Record<string, number>>;
  tmsSimulation: EvalTmsSimulationSummary;
  cost: EvalCostMetrics;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  results: EvalCaseResult[];
}
