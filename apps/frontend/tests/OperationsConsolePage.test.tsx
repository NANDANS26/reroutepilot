import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const OVERVIEW_METRICS = {
  totalNdrShipments: 12,
  customersContacted: 10,
  resolvedConversations: 7,
  reattemptsScheduled: 5,
  addressUpdated: 1,
  prepaidSwitched: 1,
  physicallyDelivered: 0,
  rtoInitiatedOrConfirmed: 1,
  optedOutCustomers: 1,
  pendingHumanTakeovers: 1,
  failedOrUnknownOperations: 1,
  verifiedActionRatePercent: 58.3,
  verifiedDeliveryRatePercent: null,
  rescueOutcomesPendingVerification: 7,
  metricDefinitions: {},
};

const SAMPLE_SHIPMENT = {
  id: "ship_1",
  awb: "AWB-OPS-101",
  brandId: "brand_a",
  brandName: "Alpha Brand",
  paymentMode: "COD",
  codAmount: "999.00",
  shipmentStatus: "NDR_OPEN",
  maskedPhone: "******4321",
  city: "Pune",
  pincode: "411001",
  latestNdrReason: "CUSTOMER_NOT_REACHABLE",
  latestAttemptNo: 1,
  latestAttemptAt: "2026-12-26T08:00:00.000Z",
  latestConversationId: "conv_1",
  latestConversationStatus: "ACTIVE",
  hasActiveTakeover: false,
  isOptedOut: false,
  updatedAt: "2026-12-26T08:05:00.000Z",
};

describe("Operations Workspace", () => {
  it("authenticates operator, displays overview + 3 sidebar groups, and navigates to NDR Queue and AI Intelligence", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/ops/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              token: "ops_tok_1",
              operator: {
                operatorId: "op_lead",
                displayName: "Ops Lead",
                allowedBrandIds: ["*"],
                isDevSession: true,
              },
            },
          })
        );
      }
      if (url.includes("/api/ops/brands")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { brands: [{ id: "brand_a", code: "alpha", name: "Alpha Brand" }] },
          })
        );
      }
      if (url.includes("/api/ops/overview")) {
        return Promise.resolve(jsonResponse({ success: true, data: { metrics: OVERVIEW_METRICS } }));
      }
      if (url.includes("/api/ops/shipments?")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { items: [SAMPLE_SHIPMENT], page: 1, pageSize: 15, total: 1, totalPages: 1 },
          })
        );
      }
      if (url.includes("/api/ops/takeovers")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { items: [], page: 1, pageSize: 15, total: 0, totalPages: 1 },
          })
        );
      }
      if (url.includes("/api/ops/timeline")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { items: [], page: 1, pageSize: 15, total: 0, totalPages: 1 },
          })
        );
      }
      if (url.includes("/api/ops/intelligence/overview")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              overview: {
                generatedAt: "2026-12-26T10:00:00.000Z",
                operationalOverview: {
                  totalNdrRecords: 12,
                  ndrReasonDistribution: [],
                  shipmentStatusDistribution: [],
                  workflowStateDistribution: [],
                  conversationCount: 10,
                  reattemptRequests: 5,
                  addressUpdateRequests: 1,
                  prepaidRequests: 1,
                  redirectRequests: 0,
                  optOuts: 1,
                  unresolvedCases: 4,
                  verifiedDeliveredOutcomes: 0,
                  verifiedRtoOutcomes: 0,
                  unverifiedOutcomes: 5,
                  conflictingOutcomes: 0,
                },
                collectorStatus: {
                  lastRunAt: null,
                  inProgress: false,
                  successCount: 0,
                  failureCount: 0,
                  shipmentsInspected: 0,
                  eventsIngested: 0,
                  duplicates: 0,
                  conflicts: 0,
                  lastError: null,
                },
                recoveryIntelligence: {
                  readinessStatus: "NOT_READY",
                  modelVersion: "v0",
                  trainingDatasetSize: 0,
                  verifiedOutcomeCoverage: 0,
                  missingEvidence: ["Insufficient verified delivery outcomes."],
                  limitations: [],
                },
                decisionIntelligence: {
                  banditReadinessStatus: "NOT_READY",
                  decisionCount: 2,
                  executedActionCount: 1,
                  failedExecutionCount: 0,
                  rewardEventCount: 0,
                  verifiedRewardCoveragePercent: null,
                  shadowRecommendations: 2,
                  humanOverrides: 0,
                  unresolvedAttributionCount: 2,
                  actionDistribution: [],
                },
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
                  items: [
                    {
                      id: "dec_1",
                      brandId: "brand_a",
                      awb: "AWB-INTEL-99",
                      recommendedAction: "SCHEDULE_REATTEMPT",
                      authoritativeAction: "SCHEDULE_REATTEMPT",
                      executedAction: "SCHEDULE_REATTEMPT",
                      executionStatus: "SUCCEEDED",
                      humanOverridden: false,
                      overrideReason: null,
                      selectionReason: "Customer confirmed tomorrow evening slot.",
                      influencingSignals: { intent: "REATTEMPT" },
                      modelVersion: "det-v1",
                      readinessStatus: "NOT_READY",
                      selectionProbability: null,
                      outcomeVerified: false,
                      verifiedOutcome: null,
                      decidedAt: "2026-12-26T09:30:00.000Z",
                    },
                  ],
                  page: 1,
                  pageSize: 10,
                  total: 1,
                },
              },
            },
          })
        );
      }
      return Promise.resolve(jsonResponse({ success: true, data: {} }));
    });

    window.history.replaceState(null, "", "/ops");
    render(<App />);

    expect(screen.getByText("Demo access code")).toBeInTheDocument();
    expect(screen.getByText("12341234")).toBeInTheDocument();

    // Empty code validation
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Operations" }));
    expect(
      screen.getByText("Please enter the demo access code (12341234) to sign in.")
    ).toBeInTheDocument();

    // Valid demo access code
    fireEvent.change(screen.getByLabelText("Access Code"), { target: { value: "12341234" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Operations" }));

    await waitFor(() => {
      expect(screen.getByText("Delivery rate pending verification")).toBeInTheDocument();
    });

    // Exact 3 sidebar groups
    expect(screen.getByText("WORKSPACE")).toBeInTheDocument();
    expect(screen.getByText("INTELLIGENCE")).toBeInTheDocument();
    expect(screen.getByText("TOOLS")).toBeInTheDocument();

    // Navigate to NDR Queue
    fireEvent.click(screen.getByRole("link", { name: "NDR Queue" }));
    await waitFor(() => {
      expect(screen.getByText("AWB-OPS-101")).toBeInTheDocument();
    });

    // Navigate to AI Intelligence
    fireEvent.click(screen.getByRole("link", { name: "AI Intelligence" }));
    await waitFor(() => {
      expect(screen.getAllByText("AWB-INTEL-99").length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText("1. What the customer said")).toBeInTheDocument();
    expect(screen.getByText("3. What the backend policy decided")).toBeInTheDocument();
  });

  it("keeps operator session on Refresh Artifacts across success, 500/network error + retry, reload, and only expires on 401", async () => {
    let researchMode: "ok" | "error500" | "network" | "unauthorized" = "ok";
    let researchCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/ops/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              token: "ops_tok_persist",
              operator: {
                operatorId: "op_lead",
                displayName: "Ops Lead",
                allowedBrandIds: ["*"],
                isDevSession: true,
              },
            },
          })
        );
      }
      if (url.includes("/api/ops/brands")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { brands: [{ id: "brand_a", code: "alpha", name: "Alpha Brand" }] },
          })
        );
      }
      if (url.includes("/api/ops/intelligence/overview")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              overview: {
                generatedAt: "2026-12-27T02:00:00.000Z",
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
                },
                collectorStatus: {
                  lastRunAt: null,
                  inProgress: false,
                  successCount: 0,
                  failureCount: 0,
                  shipmentsInspected: 0,
                  eventsIngested: 0,
                  duplicates: 0,
                  conflicts: 0,
                  lastError: null,
                },
                recoveryIntelligence: {
                  readinessStatus: "NOT_READY",
                  modelVersion: "v0",
                  trainingDatasetSize: 0,
                  verifiedOutcomeCoverage: 0,
                  missingEvidence: ["Insufficient verified delivery outcomes."],
                  limitations: [],
                },
                decisionIntelligence: {
                  banditReadinessStatus: "NOT_READY",
                  decisionCount: 0,
                  executedActionCount: 0,
                  failedExecutionCount: 0,
                  rewardEventCount: 0,
                  verifiedRewardCoveragePercent: null,
                  shadowRecommendations: 0,
                  humanOverrides: 0,
                  unresolvedAttributionCount: 0,
                  actionDistribution: [],
                },
                schedulingIntelligence: {
                  rankingMode: "DETERMINISTIC_PREFERENCE_ONLY",
                  modelReadiness: "NOT_READY",
                  tmsValidationRequired: true,
                  capacityStatusDistribution: [],
                  unknownCapacityCount: 0,
                  holidayExclusionsCount: 0,
                  confirmedBookingsCount: 0,
                },
                explainabilityLog: { items: [], page: 1, pageSize: 10, total: 0 },
              },
            },
          })
        );
      }
      if (url.includes("/api/ops/intelligence/research")) {
        researchCalls += 1;
        if (researchMode === "error500") {
          return Promise.resolve(
            jsonResponse(
              { success: false, error: { code: "SERVER_ERROR", message: "Research disk timeout" } },
              500
            )
          );
        }
        if (researchMode === "network") {
          return Promise.reject(new TypeError("NetworkError when attempting to fetch resource."));
        }
        if (researchMode === "unauthorized") {
          return Promise.resolve(
            jsonResponse(
              { success: false, error: { code: "INVALID_OPS_TOKEN", message: "Expired" } },
              401
            )
          );
        }
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              research: {
                ladeResearch: null,
                recoveryExperiment: {
                  experiment_id: `exp-recovery-sim-${researchCalls}`,
                  provenance: "SIMULATED",
                  operationally_validated: false,
                  trained_at: "2026-12-27T02:07:29.014Z",
                  selected_model: "logistic_regression",
                  sample_counts: {
                    total_simulated_shipments: 800,
                    terminal_labeled_records: 598,
                    train: 358,
                    validation: 120,
                    test: 120,
                  },
                  model_comparisons: [],
                },
                linucbExperiment: {
                  experiment_id: `exp-linucb-sim-${researchCalls}`,
                  provenance: "SIMULATED",
                  autonomous_execution_enabled: false,
                  evaluated_at: "2026-12-27T02:07:29.706Z",
                  seeds: [42, 43, 44],
                  alpha: 0.25,
                  epsilon: 0.15,
                  policy_comparison: {
                    deterministic: { mean_avg_reward: 0.2846, ci95: 0.0106 },
                    random_eligible: { mean_avg_reward: -0.074, ci95: 0.0422 },
                    linucb_epsilon_greedy: { mean_avg_reward: 0.2289, ci95: 0.0116 },
                  },
                },
              },
            },
          })
        );
      }
      return Promise.resolve(jsonResponse({ success: true, data: {} }));
    });

    window.history.replaceState(null, "", "/ops/intelligence");
    const firstRender = render(<App />);

    fireEvent.change(screen.getByLabelText("Access Code"), { target: { value: "12341234" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Operations" }));

    await waitFor(() => {
      expect(screen.getByText("Active — Simulation Trained")).toBeInTheDocument();
    });
    expect(screen.getByText("Active — Learning in Simulation")).toBeInTheDocument();
    expect(screen.getByText("1. Simulation & Demonstration Readiness")).toBeInTheDocument();
    expect(screen.getByText("2. Deployment Engineering Readiness")).toBeInTheDocument();
    expect(screen.getByText("3. Operational Promotion Readiness")).toBeInTheDocument();
    expect(screen.getByText("Simulation Ready")).toBeInTheDocument();
    expect(screen.getByText("Simulation Active")).toBeInTheDocument();
    expect(screen.getAllByText("Deployment Engineering Ready").length).toBe(2);
    expect(
      screen.getByText(/Deterministic baseline currently performs better in the reported stationary simulation/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Live operational validation: Not established \(0 \/ 200 verified observed outcomes\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Live operational validation: Not established \(0 verified operational decision\/reward pairs\)/i)
    ).toBeInTheDocument();

    // Multiple refresh clicks keep session intact
    fireEvent.click(screen.getByRole("button", { name: "Refresh Artifacts" }));
    await waitFor(() => {
      expect(screen.getByText("exp-recovery-sim-2")).toBeInTheDocument();
    });

    // 500 failure keeps operator on AI Intelligence and displays error
    researchMode = "error500";
    fireEvent.click(screen.getByRole("button", { name: "Refresh Artifacts" }));
    await waitFor(() => {
      expect(screen.getByText("Research disk timeout")).toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { name: "AI Intelligence" })).toBeInTheDocument();

    // Network failure keeps operator on AI Intelligence
    researchMode = "network";
    fireEvent.click(screen.getByRole("button", { name: "Refresh Artifacts" }));
    await waitFor(() => {
      expect(screen.getByText(/NetworkError/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { name: "AI Intelligence" })).toBeInTheDocument();

    // Retry succeeds
    researchMode = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Refresh Artifacts" }));
    await waitFor(() => {
      expect(screen.queryByText(/NetworkError/i)).not.toBeInTheDocument();
    });

    // Reload persistence: unmount and re-render <App /> at /ops/intelligence
    firstRender.unmount();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "AI Intelligence" })).toBeInTheDocument();
    });

    // Genuine 401 expires session and explains expiration
    researchMode = "unauthorized";
    fireEvent.click(screen.getByRole("button", { name: "Refresh Artifacts" }));
    await waitFor(() => {
      expect(
        screen.getByText("Your operations session has expired. Please sign in again.")
      ).toBeInTheDocument();
    });
  });
});
