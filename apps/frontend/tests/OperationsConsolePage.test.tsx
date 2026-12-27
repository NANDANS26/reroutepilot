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
  it("authenticates operator, displays overview + sidebar groups, and navigates to NDR Queue and Settings", async () => {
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
      if (url.includes("/api/ops/brand-configs")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { configs: [] },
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

    // Exact 2 sidebar groups (WORKSPACE and TOOLS)
    expect(screen.getByText("WORKSPACE")).toBeInTheDocument();
    expect(screen.getByText("TOOLS")).toBeInTheDocument();

    // Navigate to NDR Queue
    fireEvent.click(screen.getByRole("link", { name: "NDR Queue" }));
    await waitFor(() => {
      expect(screen.getByText("AWB-OPS-101")).toBeInTheDocument();
    });

    // Navigate to Settings
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Settings & Brand Configuration" })
      ).toBeInTheDocument();
    });
  });

  it("keeps operator session across 500/network errors + retry, reload, and only expires on 401", async () => {
    let ndrMode: "ok" | "error500" | "network" | "unauthorized" = "ok";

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
      if (url.includes("/api/ops/brand-configs")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { configs: [] },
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
      if (url.includes("/api/ops/shipments?")) {
        if (ndrMode === "error500") {
          return Promise.resolve(
            jsonResponse(
              { success: false, error: { code: "SERVER_ERROR", message: "NDR query timeout" } },
              500
            )
          );
        }
        if (ndrMode === "network") {
          return Promise.reject(new TypeError("NetworkError when attempting to fetch resource."));
        }
        if (ndrMode === "unauthorized") {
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
            data: { items: [SAMPLE_SHIPMENT], page: 1, pageSize: 15, total: 1, totalPages: 1 },
          })
        );
      }
      if (url.includes("/api/ops/overview")) {
        return Promise.resolve(jsonResponse({ success: true, data: { metrics: OVERVIEW_METRICS } }));
      }
      if (url.includes("/api/ops/takeovers") || url.includes("/api/ops/timeline")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { items: [], page: 1, pageSize: 15, total: 0, totalPages: 1 },
          })
        );
      }
      return Promise.resolve(jsonResponse({ success: true, data: {} }));
    });

    window.history.replaceState(null, "", "/ops/ndr");
    const firstRender = render(<App />);

    fireEvent.change(screen.getByLabelText("Access Code"), { target: { value: "12341234" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Operations" }));

    await waitFor(() => {
      expect(screen.getByText("AWB-OPS-101")).toBeInTheDocument();
    });

    // Reload persistence: unmount and re-render <App /> at /ops/ndr
    firstRender.unmount();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("AWB-OPS-101")).toBeInTheDocument();
    });

    // 500 failure keeps operator signed in and displays Retry
    ndrMode = "error500";
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    fireEvent.click(screen.getByRole("link", { name: "NDR Queue" }));
    await waitFor(() => {
      expect(screen.getByText("NDR query timeout")).toBeInTheDocument();
    });

    // Network failure keeps operator signed in
    ndrMode = "network";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.getByText(/NetworkError/i)).toBeInTheDocument();
    });

    // Retry succeeds
    ndrMode = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.getByText("AWB-OPS-101")).toBeInTheDocument();
    });

    // Genuine 401 expires session and explains expiration
    ndrMode = "unauthorized";
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    fireEvent.click(screen.getByRole("link", { name: "NDR Queue" }));
    await waitFor(() => {
      expect(
        screen.getByText("Your operations session has expired. Please sign in again.")
      ).toBeInTheDocument();
    });
  });
});
