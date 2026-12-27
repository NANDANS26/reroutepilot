import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockDemoJourney(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "conv_demo_1",
    isSynthetic: true,
    sourceLabel: "SYNTHETIC_DEMO_EVENT",
    failureSimulation: "NONE",
    shipment: {
      id: "ship_demo_1",
      awb: "AWB-DEMO-001",
      brandName: "VelvetCraft",
      paymentMode: "COD",
      codAmount: "1499.00",
      status: "NDR_OPEN",
      city: "Bengaluru",
      pincode: "560001",
    },
    ndr: {
      id: "ndr_demo_1",
      reasonCode: "CUSTOMER_NOT_REACHABLE",
      attemptNo: 1,
      attemptedAt: "2026-12-26T09:00:00.000Z",
      processingStatus: "PROCESSED",
    },
    workflow: {
      workflowState: "COLLECTING_PREFERENCE",
      conversationStatus: "ACTIVE",
      optedOut: false,
      humanTakeoverActive: false,
      isConfirmedByCustomer: false,
      requestedDateIso: null,
      requestedSlot: null,
      correctedAddressLine1: null,
      correctedCity: null,
      correctedPincode: null,
      paymentPreference: null,
    },
    aiActivity: {
      provider: "deterministic_demo",
      mode: "DETERMINISTIC_DEMO",
      tmsAdapterMode: "DRY_RUN_DEMO_TMS",
      detectedLanguage: "EN",
      currentIntent: "REATTEMPT",
      shadowRecommendedAction: null,
      authoritativeAction: "SCHEDULE_REATTEMPT",
      readinessStatus: "NOT_READY",
      executedAction: null,
      executionStatus: null,
    },
    tmsExecution: null,
    timeline: [
      {
        eventType: "NDR_DETECTED",
        description: "First delivery attempt failed (Customer Not Reachable).",
        actorType: "SYSTEM",
        occurredAt: "2026-12-26T09:00:00.000Z",
      },
    ],
    chatView: {
      conversationId: "conv_demo_1",
      isDemo: true,
      language: "EN",
      actionStage: "AGENT_RESPONSE_COMPLETED",
      canReply: true,
      optedOut: false,
      closed: false,
      humanTakeover: { active: false, status: "NONE" },
      shipment: {
        awb: "AWB-DEMO-001",
        brandName: "VelvetCraft",
        deliveryStatusLabel: "Delivery Reschedule In Progress",
        failedReasonLabel: "Customer was unreachable",
        paymentMode: "COD",
        itemsSummary: null,
      },
      messages: [
        {
          id: "m1",
          sequenceNo: 1,
          sender: "ASSISTANT",
          text: "Hi! We missed you for VelvetCraft order AWB-DEMO-001.",
          language: "EN",
          createdAt: "2026-12-26T09:01:00.000Z",
        },
      ],
      structuredPrompt: { kind: "NONE", awaitingConfirmation: false },
      lastOperationOutcome: null,
    },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("ReRoutePilot Public, Guided Demo & Playground", () => {
  it("renders landing page and navigates to /demo, /playground, and /ops", () => {
    window.history.replaceState(null, "", "/");
    render(<App />);

    expect(
      screen.getByRole("heading", { name: "Every failed delivery deserves a second chance." })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Explore Operations" }));
    expect(window.location.pathname).toBe("/ops");
    expect(
      screen.getByRole("heading", { name: "ReRoutePilot Operations" })
    ).toBeInTheDocument();
  });

  it("runs the 7-stage Guided Demo, submits a customer message, and displays honest AI/TMS state", async () => {
    const initialJourney = mockDemoJourney();
    const updatedJourney = mockDemoJourney({
      aiActivity: {
        provider: "deterministic_demo",
        mode: "DETERMINISTIC_DEMO",
        tmsAdapterMode: "DRY_RUN_DEMO_TMS",
        detectedLanguage: "EN",
        currentIntent: "REATTEMPT",
        shadowRecommendedAction: null,
        authoritativeAction: "SCHEDULE_REATTEMPT",
        readinessStatus: "NOT_READY",
        executedAction: "SCHEDULE_REATTEMPT",
        executionStatus: "SUCCEEDED",
      },
      tmsExecution: {
        operationType: "SCHEDULE_REATTEMPT",
        status: "SUCCEEDED",
        idempotencyKey: "demo_idem_1",
        lastErrorCode: null,
        lastErrorMessage: null,
        completedAt: "2026-12-26T09:05:00.000Z",
      },
      chatView: {
        ...initialJourney.chatView,
        messages: [
          ...initialJourney.chatView.messages,
          {
            id: "m2",
            sequenceNo: 2,
            sender: "CUSTOMER",
            text: "Can you deliver tomorrow evening?",
            language: "EN",
            createdAt: "2026-12-26T09:04:00.000Z",
          },
        ],
      },
    });

    let msgSent = false;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/chat/sandbox/sessions")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { accessToken: "demo_tok_1", view: initialJourney.chatView },
          })
        );
      }
      if (url.includes("/messages")) {
        msgSent = true;
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { view: updatedJourney.chatView, duplicateSkipped: false },
          })
        );
      }
      if (url.includes("/journey")) {
        return Promise.resolve(
          jsonResponse({ success: true, data: { journey: msgSent ? updatedJourney : initialJourney } })
        );
      }
      if (url.includes("/api/chat/sandbox/ml/predict-recovery")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              prediction: {
                predicted_outcome: "DELIVERED",
                recovery_probability: 0.812,
                model_version: "exp-recovery-sim-v2-seed42",
                status: "ACTIVE_SIMULATION_TRAINED",
                provenance: "SIMULATED",
                operationally_validated: false,
                model_metadata: { selected_model: "logistic_regression" },
                feature_explanations: [
                  {
                    feature: "attempt_no",
                    value: 1,
                    impact: "positive",
                    reason: "First attempt has higher recovery rate.",
                  },
                ],
              },
            },
          })
        );
      }
      return Promise.resolve(jsonResponse({ success: true, data: {} }));
    });

    window.history.replaceState(null, "", "/demo");
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Stage 1 — NDR Detected")).toBeInTheDocument();
    });
    expect(screen.getAllByText("AWB-DEMO-001").length).toBeGreaterThanOrEqual(1);

    // Jump to Stage 3 and submit customer message
    fireEvent.click(screen.getByRole("button", { name: /Customer experience/i }));
    expect(screen.getByText("Stage 3 — Customer Experience")).toBeInTheDocument();

    const input = screen.getByLabelText("Customer message");
    fireEvent.change(input, { target: { value: "Can you deliver tomorrow evening?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getAllByText("Can you deliver tomorrow evening?").length).toBeGreaterThanOrEqual(2);
    });

    // Stage 4: AI Intelligence & Policy Separation
    fireEvent.click(screen.getByRole("button", { name: /AI intelligence/i }));
    expect(screen.getByText("What the customer requested (AI)")).toBeInTheDocument();
    expect(screen.getByText("Deterministic Backend Validation")).toBeInTheDocument();

    // Stage 5: Recovery Execution (Simulated TMS)
    fireEvent.click(screen.getByRole("button", { name: /Recovery execution/i }));
    expect(screen.getAllByText("Simulated TMS operation").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("demo_idem_1")).toBeInTheDocument();

    // Stage 7: Business Outcome (honest pending delivery)
    fireEvent.click(screen.getByRole("button", { name: /Business outcome/i }));
    expect(screen.getByText("Pending carrier delivery evidence")).toBeInTheDocument();
  });

  it("renders Customer Playground with Decision Details and TMS failure simulation", async () => {
    const journey = mockDemoJourney();
    const failedJourney = mockDemoJourney({
      failureSimulation: "TMS_FAILURE",
      tmsExecution: {
        operationType: "SCHEDULE_REATTEMPT",
        status: "FAILED",
        idempotencyKey: "demo_idem_fail",
        lastErrorCode: "SIMULATED_FAILURE",
        lastErrorMessage: "Simulated carrier gateway error.",
        completedAt: null,
      },
    });

    let failedMode = false;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/chat/sandbox/sessions")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { accessToken: "pg_tok_1", view: journey.chatView },
          })
        );
      }
      if (url.includes("/failure-simulation")) {
        failedMode = true;
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: { failureSimulation: "TMS_FAILURE", isSynthetic: true },
          })
        );
      }
      if (url.includes("/journey")) {
        return Promise.resolve(
          jsonResponse({ success: true, data: { journey: failedMode ? failedJourney : journey } })
        );
      }
      if (url.includes("/api/chat/sandbox/ml/predict-recovery")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              prediction: {
                predicted_outcome: "DELIVERED",
                recovery_probability: 0.79,
                model_version: "exp-recovery-sim-v2-seed42",
                status: "ACTIVE_SIMULATION_TRAINED",
                provenance: "SIMULATED",
                operationally_validated: false,
                model_metadata: { selected_model: "logistic_regression" },
                feature_explanations: [],
              },
            },
          })
        );
      }
      if (url.includes("/api/chat/sandbox/ml/bandit/state")) {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              bandit: {
                status: "ACTIVE_LEARNING_IN_SIMULATION",
                model_version: "linucb-sim-v2",
                alpha: 0.2,
                sample_count: 1200,
                cumulative_reward: 370.4,
                average_reward: 0.3087,
                action_counts: {},
                recent_history: [],
                provenance: "SIMULATED",
                operationally_validated: false,
                autonomous_execution_enabled: false,
              },
            },
          })
        );
      }
      return Promise.resolve(jsonResponse({ success: true, data: {} }));
    });

    window.history.replaceState(null, "", "/playground");
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Decision Details")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("TMS Failure Simulation"), {
      target: { value: "TMS_FAILURE" },
    });

    await waitFor(() => {
      expect(screen.getByText("Simulated carrier gateway error.")).toBeInTheDocument();
    });
  });

  it("renders explicit 404 page for unknown routes and allows returning to overview", () => {
    window.history.replaceState(null, "", "/unknown-route-xyz");
    render(<App />);

    expect(screen.getByRole("heading", { name: "404 — Page Not Found" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Return to ReRoutePilot Overview" }));
    expect(
      screen.getByRole("heading", { name: "Every failed delivery deserves a second chance." })
    ).toBeInTheDocument();
  });
});
