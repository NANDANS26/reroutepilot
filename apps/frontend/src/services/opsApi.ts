import type {
  OpsAnalyticsResult,
  OpsBrandConfigDetail,
  OpsBrandConfigItem,
  OpsBrandOption,
  OpsConversationDetail,
  OpsConversationListItem,
  OpsEvalRunDetail,
  OpsEvalRunSummary,
  OpsIntelligenceOverview,
  OpsNdrSyncStatus,
  OpsOperatorSession,
  OpsOverviewMetrics,
  OpsResearchOverview,
  OpsShipmentDetail,
  OpsShipmentListItem,
  OpsTakeoverListItem,
  OpsTimelineItem,
  PaginatedResponse,
} from "../types/ops";
import { apiRequest } from "./api";

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") {
      qs.set(k, String(v));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

export function loginOpsOperator(params: {
  operatorId: string;
  displayName?: string;
  accessCode?: string;
}): Promise<{ token: string; operator: OpsOperatorSession }> {
  return apiRequest<{ token: string; operator: OpsOperatorSession }>("/api/ops/auth/login", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function fetchOpsBrands(token: string): Promise<{ brands: OpsBrandOption[] }> {
  return apiRequest<{ brands: OpsBrandOption[] }>("/api/ops/brands", {
    headers: authHeaders(token),
  });
}

export function fetchOpsOverview(
  token: string,
  brandId?: string
): Promise<{ metrics: OpsOverviewMetrics }> {
  return apiRequest<{ metrics: OpsOverviewMetrics }>(
    `/api/ops/overview${buildQuery({ brandId })}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsShipments(
  token: string,
  params: {
    brandId?: string;
    search?: string;
    reasonCode?: string;
    shipmentStatus?: string;
    conversationStatus?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortOrder?: string;
  }
): Promise<PaginatedResponse<OpsShipmentListItem>> {
  return apiRequest<PaginatedResponse<OpsShipmentListItem>>(
    `/api/ops/shipments${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsShipmentDetail(
  token: string,
  shipmentId: string
): Promise<{ shipment: OpsShipmentDetail }> {
  return apiRequest<{ shipment: OpsShipmentDetail }>(
    `/api/ops/shipments/${encodeURIComponent(shipmentId)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsConversations(
  token: string,
  params: {
    brandId?: string;
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<PaginatedResponse<OpsConversationListItem>> {
  return apiRequest<PaginatedResponse<OpsConversationListItem>>(
    `/api/ops/conversations${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsConversationDetail(
  token: string,
  conversationId: string
): Promise<{ conversation: OpsConversationDetail }> {
  return apiRequest<{ conversation: OpsConversationDetail }>(
    `/api/ops/conversations/${encodeURIComponent(conversationId)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsTakeovers(
  token: string,
  params: {
    brandId?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<PaginatedResponse<OpsTakeoverListItem>> {
  return apiRequest<PaginatedResponse<OpsTakeoverListItem>>(
    `/api/ops/takeovers${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function assignOpsTakeover(
  token: string,
  takeoverId: string,
  operatorRef?: string
): Promise<{ takeover: OpsTakeoverListItem }> {
  return apiRequest<{ takeover: OpsTakeoverListItem }>(
    `/api/ops/takeovers/${encodeURIComponent(takeoverId)}/assign`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ operatorRef }),
    }
  );
}

export function resolveOpsTakeover(
  token: string,
  takeoverId: string,
  params: { resolutionNotes?: string; close?: boolean }
): Promise<{ takeover: OpsTakeoverListItem }> {
  return apiRequest<{ takeover: OpsTakeoverListItem }>(
    `/api/ops/takeovers/${encodeURIComponent(takeoverId)}/resolve`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify(params),
    }
  );
}

export function resumeOpsConversationAutomation(
  token: string,
  conversationId: string
): Promise<{ conversationStatus: string; isAiPaused: boolean }> {
  return apiRequest<{ conversationStatus: string; isAiPaused: boolean }>(
    `/api/ops/conversations/${encodeURIComponent(conversationId)}/resume`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({}),
    }
  );
}

export function fetchOpsTimeline(
  token: string,
  params: {
    brandId?: string;
    eventType?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<PaginatedResponse<OpsTimelineItem>> {
  return apiRequest<PaginatedResponse<OpsTimelineItem>>(
    `/api/ops/timeline${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsAnalytics(
  token: string,
  params: {
    brandId?: string;
    dateFrom?: string;
    dateTo?: string;
    reasonCode?: string;
    shipmentStatus?: string;
    conversationStatus?: string;
    operationStatus?: string;
  }
): Promise<{ analytics: OpsAnalyticsResult }> {
  return apiRequest<{ analytics: OpsAnalyticsResult }>(
    `/api/ops/analytics${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsBrandConfigs(
  token: string,
  brandId?: string
): Promise<{ configs: OpsBrandConfigItem[] }> {
  return apiRequest<{ configs: OpsBrandConfigItem[] }>(
    `/api/ops/brand-configs${buildQuery({ brandId })}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsBrandConfigDetail(
  token: string,
  brandId: string
): Promise<{ detail: OpsBrandConfigDetail }> {
  return apiRequest<{ detail: OpsBrandConfigDetail }>(
    `/api/ops/brand-configs/${encodeURIComponent(brandId)}`,
    { headers: authHeaders(token) }
  );
}

export function updateOpsBrandConfig(
  token: string,
  brandId: string,
  payload: {
    expectedVersion?: number;
    communicationTone: string;
    supportedLanguages: Array<"EN" | "HI" | "HINGLISH" | "TA">;
    allowedActions: Array<
      "SCHEDULE_REATTEMPT" | "UPDATE_ADDRESS" | "SWITCH_PAYMENT_MODE" | "CONFIRM_RTO" | "OPT_OUT"
    >;
    maxReminders: number;
  }
): Promise<{ detail: OpsBrandConfigDetail }> {
  return apiRequest<{ detail: OpsBrandConfigDetail }>(
    `/api/ops/brand-configs/${encodeURIComponent(brandId)}`,
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    }
  );
}

export function fetchOpsEvalRuns(token: string): Promise<{ runs: OpsEvalRunSummary[] }> {
  return apiRequest<{ runs: OpsEvalRunSummary[] }>("/api/ops/eval/runs", {
    headers: authHeaders(token),
  });
}

export function fetchOpsEvalRunDetail(
  token: string,
  runId: string
): Promise<{ run: OpsEvalRunDetail }> {
  return apiRequest<{ run: OpsEvalRunDetail }>(
    `/api/ops/eval/runs/${encodeURIComponent(runId)}`,
    { headers: authHeaders(token) }
  );
}

export function triggerOpsEvalRun(
  token: string,
  payload: { name?: string; limit?: number; useLiveGemini?: boolean } = {}
): Promise<{ run: OpsEvalRunDetail }> {
  return apiRequest<{ run: OpsEvalRunDetail }>("/api/ops/eval/runs", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(payload),
    timeoutMs: 90_000,
  });
}

export function fetchOpsIntelligenceOverview(
  token: string,
  params: {
    brandId?: string;
    dateFrom?: string;
    dateTo?: string;
    reasonCode?: string;
    workflowStatus?: string;
    actionType?: string;
    verificationStatus?: string;
    page?: number;
    pageSize?: number;
  } = {}
): Promise<{ overview: OpsIntelligenceOverview }> {
  return apiRequest<{ overview: OpsIntelligenceOverview }>(
    `/api/ops/intelligence/overview${buildQuery(params)}`,
    { headers: authHeaders(token) }
  );
}

export function fetchOpsIntelligenceDiagnostics(token: string): Promise<{
  mlServiceReachable: boolean;
  shadowModeEnforced: boolean;
}> {
  return apiRequest<{ mlServiceReachable: boolean; shadowModeEnforced: boolean }>(
    "/api/ops/intelligence/diagnostics",
    { headers: authHeaders(token) }
  );
}

export function fetchOpsResearchOverview(
  token: string
): Promise<{ research: OpsResearchOverview }> {
  return apiRequest<{ research: OpsResearchOverview }>("/api/ops/intelligence/research", {
    headers: authHeaders(token),
  });
}

export function runOpsBanditStep(
  token: string,
  params: { scenario: string; paymentMode?: "COD" | "PREPAID"; attemptNo?: number }
): Promise<{
  step: import("../types/ops").BanditSimulationStepResult;
}> {
  return apiRequest("/api/ops/intelligence/bandit/step", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(params),
  });
}

export function runOpsBanditBatch(
  token: string,
  nSteps = 25
): Promise<{
  batch: {
    steps_executed: number;
    batch_avg_reward: number;
    state: import("../types/ops").BanditSimulationState;
  };
}> {
  return apiRequest("/api/ops/intelligence/bandit/batch", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ nSteps }),
  });
}

export interface OpsEndToEndSimulationResult {
  simulation_id: string;
  executed_at: string;
  seed: number;
  n_scenarios: number;
  provenance: string;
  operationally_validated: boolean;
  policy_violations: number;
  outcome_counts: Record<string, number>;
  cumulative_reward: number;
  bandit_sample_count: number;
  traces: Array<{
    step: number;
    shipment_id: string;
    scenario: string;
    ndr_reason: string;
    payment_mode: string;
    delivery_probability: number;
    rto_probability: number;
    eligible_actions: string[];
    linucb_recommended: string;
    deterministic_baseline: string;
    authoritative_action: string;
    simulated_outcome: string;
    reward_status: string;
    reward: number;
    parameter_updated: boolean;
    provenance: string;
  }>;
}

export function runOpsEndToEndSimulation(
  token: string,
  params: { nScenarios?: number; seed?: number } = {}
): Promise<{ simulation: OpsEndToEndSimulationResult }> {
  return apiRequest("/api/ops/intelligence/simulation/run", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(params),
  });
}

export function fetchOpsNdrSyncStatus(
  token: string
): Promise<{ syncStatus: OpsNdrSyncStatus }> {
  return apiRequest<{ syncStatus: OpsNdrSyncStatus }>("/api/ops/ndr/sync/status", {
    headers: authHeaders(token),
  });
}

export function triggerOpsNdrSync(
  token: string,
  params: {
    status?: "open" | "closed";
    startPage?: number;
    maxPages?: number;
    perPage?: number;
  } = {}
): Promise<{
  syncStatus: OpsNdrSyncStatus;
  nextPage?: number | null;
  result?: {
    totalFetched: number;
    created: number;
    updated: number;
    unchanged: number;
    duplicatesSkipped: number;
    failedCount: number;
    pagesFetched: number;
    paginationCompleted: boolean;
  };
}> {
  return apiRequest("/api/ops/ndr/sync", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(params),
  });
}
