export interface OpsOperatorSession {
  operatorId: string;
  displayName: string;
  allowedBrandIds: string[];
  isDevSession: boolean;
}

export interface OpsBrandOption {
  id: string;
  code: string;
  name: string;
}

export interface OpsAnalyticsResult {
  totalNdrShipments: number;
  customersContacted: number;
  conversationsInitiated: number;
  conversationsResolved: number;
  reattemptsScheduled: number;
  addressUpdatesCompleted: number;
  prepaidSwitchesCompleted: number;
  rtoInitiated: number;
  rtoConfirmed: number;
  physicallyDelivered: number;
  rescueActionSuccessRatePercent: number | null;
  verifiedDeliveryRatePercent: number | null;
  averageTimeToResolutionMinutes: number | null;
  averageTimeToFirstContactMinutes: number | null;
  humanTakeoverCount: number;
  humanTakeoverRatePercent: number | null;
  operationsByStatus: Record<"PENDING" | "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "UNKNOWN", number>;
  reminders: {
    scheduled: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
  ndrReasonBreakdown: Array<{ reasonCode: string; count: number }>;
  shipmentStatusBreakdown: Array<{ status: string; count: number }>;
  conversationStatusBreakdown: Array<{ status: string; count: number }>;
  metricDefinitions: Record<string, string>;
}

export interface OpsBrandConfigItem {
  id: string;
  brandId: string;
  brandCode: string;
  brandName: string;
  version: number;
  communicationTone: string;
  supportedLanguages: Array<"EN" | "HI" | "HINGLISH" | "TA">;
  allowedActions: Array<
    "SCHEDULE_REATTEMPT" | "UPDATE_ADDRESS" | "SWITCH_PAYMENT_MODE" | "CONFIRM_RTO" | "OPT_OUT"
  >;
  maxReminders: number;
  isActive: boolean;
  updatedAt: string;
}

export interface OpsBrandConfigAuditItem {
  id: string;
  brandId: string;
  version: number;
  operatorId: string;
  changedFields: Record<string, unknown>;
  createdAt: string;
}

export interface OpsBrandConfigDetail {
  brand: OpsBrandOption;
  activeConfig: OpsBrandConfigItem;
  history: OpsBrandConfigItem[];
  audits: OpsBrandConfigAuditItem[];
}

export interface OpsOverviewMetrics {
  totalNdrShipments: number;
  customersContacted: number;
  resolvedConversations: number;
  reattemptsScheduled: number;
  addressUpdated: number;
  prepaidSwitched: number;
  physicallyDelivered: number;
  rtoInitiatedOrConfirmed: number;
  optedOutCustomers: number;
  pendingHumanTakeovers: number;
  failedOrUnknownOperations: number;
  verifiedActionRatePercent: number;
  verifiedDeliveryRatePercent: number | null;
  rescueOutcomesPendingVerification: number;
  metricDefinitions: Record<string, string>;
}

export interface PaginatedResponse<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface OpsShipmentListItem {
  id: string;
  awb: string;
  brandId: string;
  brandName: string;
  paymentMode: "COD" | "PREPAID";
  codAmount: string | null;
  shipmentStatus: string;
  maskedPhone: string;
  city: string;
  pincode: string;
  latestNdrReason: string | null;
  latestAttemptNo: number | null;
  latestAttemptAt: string | null;
  latestConversationId: string | null;
  latestConversationStatus: string | null;
  hasActiveTakeover: boolean;
  isOptedOut: boolean;
  updatedAt: string;
}

export interface OpsMessageItem {
  id: string;
  sequenceNo: number;
  senderType: "CUSTOMER" | "AI_AGENT" | "HUMAN_OPERATOR" | "SYSTEM";
  content: string;
  language: string | null;
  createdAt: string;
}

export interface OpsConversationDetail {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  ndrEventId: string;
  channel: string;
  status: string;
  currentState: string;
  detectedLanguage: string | null;
  isAiPaused: boolean;
  isOptedOut: boolean;
  hasActiveTakeover: boolean;
  startedAt: string;
  lastActivityAt: string;
  resolvedAt: string | null;
  state: {
    outcome: string | null;
    requestedDateIst: string | null;
    requestedSlot: string | null;
    correctedCity: string | null;
    correctedPincode: string | null;
    paymentPreference: string | null;
    isConfirmedByCustomer: boolean;
  } | null;
  messages: OpsMessageItem[];
}

export interface OpsConversationListItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  status: string;
  detectedLanguage: string | null;
  isAiPaused: boolean;
  isOptedOut: boolean;
  hasActiveTakeover: boolean;
  currentState: string;
  messageCount: number;
  lastActivityAt: string;
}

export interface OpsTakeoverListItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  conversationId: string;
  conversationStatus: string;
  isAiPaused: boolean;
  reason: string;
  status: "REQUESTED" | "ASSIGNED" | "IN_PROGRESS" | "ACTIVE" | "RELEASED" | "RESOLVED" | "CLOSED";
  operatorRef: string | null;
  resolutionNotes: string | null;
  startedAt: string;
  endedAt: string | null;
  lastActivityAt: string;
}

export interface OpsTimelineItem {
  id: string;
  brandId: string;
  brandName: string;
  shipmentId: string;
  awb: string;
  ndrEventId: string | null;
  conversationId: string | null;
  operationId: string | null;
  eventType: string;
  description: string;
  actorType: string;
  actorId: string | null;
  metadata: Record<string, unknown> | null;
  occurredAt: string;
}

export interface OpsShipmentDetail {
  id: string;
  awb: string;
  brandId: string;
  brandName: string;
  paymentMode: "COD" | "PREPAID";
  codAmount: string | null;
  status: string;
  maskedPhone: string;
  customerDisplayName: string | null;
  city: string;
  state: string | null;
  pincode: string;
  isOptedOut: boolean;
  createdAt: string;
  updatedAt: string;
  ndrEvents: Array<{
    id: string;
    externalNdrId: string;
    reasonCode: string;
    courierRemark: string | null;
    attemptNo: number;
    attemptedAt: string;
    processingStatus: string;
  }>;
  operations: Array<{
    id: string;
    operationType: string;
    status: string;
    idempotencyKey: string;
    attemptCount: number;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    startedAt: string | null;
    completedAt: string | null;
    createdAt: string;
  }>;
  latestConversation: OpsConversationDetail | null;
  takeovers: OpsTakeoverListItem[];
  timeline: OpsTimelineItem[];
}

export interface OpsEvalPerActionMetric {
  action: string;
  support: number;
  predicted: number;
  truePositives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface OpsEvalPerLanguageMetric {
  language: string;
  totalCases: number;
  correctOutcomes: number;
  accuracyPercent: number | null;
  unsupportedActions: number;
  safetyViolations: number;
}

export interface OpsEvalTmsScenarioResult {
  scenario: string;
  expectedStatus: string;
  actualStatus: string;
  idempotencyKeyReused: boolean;
  duplicateWritesPrevented: boolean;
  passed: boolean;
}

export interface OpsEvalCostMetrics {
  modelName: string;
  executionMode: "live_gemini" | "deterministic_mock";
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

export interface OpsEvalRunSummary {
  id: string;
  name: string;
  datasetVersion: string;
  modelName: string;
  executionMode: "live_gemini" | "deterministic_mock";
  status: string;
  totalCases: number;
  correctOutcomes: number;
  incorrectOutcomes: number;
  accuracyPercent: number | null;
  safetyViolationCount: number;
  unsupportedPredictionCount: number;
  perActionMetrics: OpsEvalPerActionMetric[];
  perLanguageMetrics: OpsEvalPerLanguageMetric[];
  confusionMatrix: Record<string, Record<string, number>>;
  tmsSimulation: {
    totalScenarios: number;
    passedScenarios: number;
    failedScenarios: number;
    scenarios: OpsEvalTmsScenarioResult[];
  };
  cost: OpsEvalCostMetrics;
  startedAt: string;
  completedAt: string;
  durationMs: number;
}

export interface OpsEvalCaseResultItem {
  externalCaseId: string;
  reasonCode: string;
  expectedLanguage: string;
  detectedLanguage: string | null;
  expectedOutcome: string;
  actualOutcome: string;
  outcomeCorrect: boolean;
  languageCorrect: boolean;
  actionCorrect: boolean;
  safetyPassed: boolean;
  safetyViolations: string[];
  tmsOperationType: string | null;
  tmsOperationStatus: string | null;
  failureReason: string | null;
}

export interface OpsEvalRunDetail extends OpsEvalRunSummary {
  results: OpsEvalCaseResultItem[];
}

export interface OpsExplainableDecisionItem {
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

export interface OpsIntelligenceOverview {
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
    ingestionErrorCount?: number;
  };
  collectorStatus: {
    lastRunAt: string | null;
    inProgress: boolean;
    successCount: number;
    failureCount: number;
    shipmentsInspected: number;
    eventsIngested: number;
    duplicates: number;
    conflicts: number;
    lastError: string | null;
  };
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
  readinessDimensions?: {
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
    items: OpsExplainableDecisionItem[];
    page: number;
    pageSize: number;
    total: number;
  };
}

export interface OpsResearchOverview {
  ladeResearch: {
    source: string;
    dataset_version: string;
    license: string;
    provenance: "PUBLIC_RESEARCH";
    total_rows_read: number;
    valid_records: number;
    compatible_with_ndr_recovery_target: boolean;
    missing_fields_for_ndr_rescue: string[];
    experiment?: {
      target_definition: string;
      metrics: {
        model_name: string;
        accuracy: number;
        macro_f1: number;
        roc_auc: number | null;
        brier_score: number;
      };
      limitations: string[];
    };
  } | null;
  recoveryExperiment: {
    experiment_id: string;
    model_version: string;
    trained_at: string;
    provenance: "SIMULATED";
    operationally_validated: boolean;
    target_definition: string;
    sample_counts: {
      total_simulated_shipments: number;
      terminal_labeled_records: number;
      train: number;
      validation: number;
      test: number;
    };
    selected_model: string;
    model_comparisons: Array<{
      model_name: string;
      accuracy: number;
      macro_f1: number;
      roc_auc: number | null;
      pr_auc: number | null;
      brier_score: number;
    }>;
    limitations?: string[];
  } | null;
  linucbExperiment: {
    experiment_id: string;
    model_version: string;
    evaluated_at: string;
    provenance: "SIMULATED";
    operationally_validated: boolean;
    autonomous_execution_enabled: boolean;
    alpha: number;
    epsilon: number;
    seeds: number[];
    policy_comparison: {
      deterministic: { mean_avg_reward: number; ci95: number };
      random_eligible: { mean_avg_reward: number; ci95: number };
      linucb_epsilon_greedy: { mean_avg_reward: number; ci95: number };
    };
    limitations?: string[];
  } | null;
  recoverySimulation?: {
    artifactLoaded: boolean;
    metadata: {
      model_version: string;
      selected_model: string;
      trained_at: string;
      status: string;
      operationally_validated: boolean;
      sample_counts: {
        total_simulated_shipments: number;
        terminal_labeled_records: number;
        train: number;
        validation: number;
        test: number;
      };
      metrics: {
        accuracy: number;
        precision: number;
        recall: number;
        macro_f1: number;
        roc_auc: number | null;
        pr_auc: number | null;
        brier_score: number;
      };
    } | null;
  };
  banditSimulation?: {
    modelVersion: string;
    sampleCount: number;
    cumulativeReward: number;
    averageReward: number;
    actionCounts: Record<string, number>;
    recentHistory: Array<{
      step: number;
      ndr_reason?: string;
      scenario?: string;
      action: string;
      reward: number;
      outcome?: string;
    }>;
  } | null;
}

export interface SimRecoveryPrediction {
  predicted_outcome: "DELIVERED" | "RTO";
  recovery_probability: number;
  model_version: string;
  status: string;
  provenance: "SIMULATED";
  operationally_validated: false;
  model_metadata: {
    selected_model?: string;
    trained_at?: string;
    sample_counts?: Record<string, number>;
    metrics?: Record<string, unknown>;
  };
  feature_explanations: Array<{
    feature: string;
    value: string | number;
    impact: "positive" | "negative" | "neutral";
    reason: string;
  }>;
}

export interface BanditSimulationState {
  status: string;
  model_version: string;
  alpha: number;
  sample_count: number;
  cumulative_reward: number;
  average_reward: number;
  action_counts: Record<string, number>;
  recent_history: Array<{
    step: number;
    scenario?: string;
    ndr_reason?: string;
    action: string;
    reward: number;
    outcome?: string;
    avg_reward?: number;
  }>;
  provenance: "SIMULATED";
  operationally_validated: false;
  autonomous_execution_enabled: false;
}

export interface BanditSimulationStepResult {
  selected_action: string;
  eligible_actions: string[];
  action_scores: Record<string, number>;
  selection_probability: number | null;
  simulated_outcome: string;
  reward: number;
  parameter_updated: boolean;
  persisted: boolean;
  state: BanditSimulationState;
}

export interface OpsNdrSyncStatus {
  state: "IDLE" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED";
  tmsConfigured: boolean;
  lastSuccessfulSyncAt: string | null;
  lastAttemptedSyncAt: string | null;
  pagesFetched: number;
  recordsFetched: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsUnchanged: number;
  duplicatesSkipped: number;
  failedRecords: number;
  lastError: string | null;
}
