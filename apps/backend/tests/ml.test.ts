import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { ConversationStatus, LanguageCode, NdrReasonCode, PaymentMode, ShipmentStatus } from "@prisma/client";
import { createApp } from "../src/app";
import { AgentOrchestrator, type LlmProvider } from "../src/modules/agent";
import { DemoChatSessionService } from "../src/modules/chat";
import { MlClient } from "../src/modules/ml";
import { OpsService, type OpsRepository } from "../src/modules/ops";
import type { HumanTakeoverService } from "../src/modules/takeover";

describe("Phase 1-3 ML Integration — Node.js MlClient & Safe Fallbacks", () => {
  it("returns null immediately when ML_SERVICE_URL is unconfigured", async () => {
    const client = new MlClient({});
    expect(client.isConfigured()).toBe(false);
    expect(
      await client.predictNdr({
        brand: "Wakefit",
        attemptNo: 1,
        paymentMode: "COD",
        codAmount: 499,
        city: "Mumbai",
        pincode: "400013",
      })
    ).toBeNull();
    expect(await client.predictCustomerIntent({ message: "Tomorrow morning" })).toBeNull();
  });

  it("parses valid NDR and Customer Intent responses and falls back to null on timeout or HTTP 500", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            predicted_reason: "CUSTOMER_NOT_REACHABLE",
            probabilities: { CUSTOMER_NOT_REACHABLE: 0.42 },
            confidence: 0.42,
            model_name: "logistic_regression",
            model_version: "ndr-logistic_regression-v1.0.0",
            predicted_at: "2026-12-24T14:00:00Z",
            note: "Enriches authoritative TMS reason_code",
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            predicted_intent: "REQUEST_REATTEMPT",
            score: 0.88,
            top_alternatives: [{ intent: "CONFIRMATION", score: 0.06 }],
            requires_clarification: false,
            detected_script: "HINGLISH",
            model_name: "tfidf_char_logreg",
            model_version: "intent-tfidf_char_logreg-v1.0.0",
            predicted_at: "2026-12-24T14:00:00Z",
            is_calibrated_probability: false,
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response("Service error", { status: 500 }))
      .mockRejectedValueOnce(Object.assign(new Error("Aborted"), { name: "AbortError" }));

    const client = new MlClient({
      baseUrl: "http://127.0.0.1:8001",
      timeoutMs: 1000,
      fetchImpl: fetchMock,
    });

    const ndr = await client.predictNdr(
      {
        brand: "Wakefit",
        attemptNo: 2,
        paymentMode: "COD",
        codAmount: 499,
        city: "Mumbai",
        pincode: "400013",
      },
      "corr-ml-1"
    );
    expect(ndr?.predictedReason).toBe("CUSTOMER_NOT_REACHABLE");
    expect(ndr?.modelVersion).toBe("ndr-logistic_regression-v1.0.0");

    const intent = await client.predictCustomerIntent(
      { message: "Kal shaam ko bhej do", languageHint: "HINGLISH" },
      "corr-ml-2"
    );
    expect(intent?.predictedIntent).toBe("REQUEST_REATTEMPT");
    expect(intent?.isCalibratedProbability).toBe(false);

    // HTTP 500 -> null fallback
    expect(await client.predictNdr({
      brand: "Wakefit",
      attemptNo: 1,
      paymentMode: "COD",
      codAmount: 100,
      city: "Delhi",
      pincode: "110001",
    })).toBeNull();

    // AbortError / timeout -> null fallback
    expect(await client.predictCustomerIntent({ message: "STOP" })).toBeNull();
  });

  it("integrates MlClient into AgentOrchestrator without bypassing STOP or LLM validation", async () => {
    const mlClient = new MlClient({
      baseUrl: "http://127.0.0.1:8001",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            predicted_intent: "REQUEST_REATTEMPT",
            score: 0.91,
            top_alternatives: [],
            requires_clarification: false,
            detected_script: "EN",
            model_name: "tfidf_char_logreg",
            model_version: "intent-tfidf_char_logreg-v1.0.0",
            predicted_at: "2026-12-24T14:00:00Z",
            is_calibrated_probability: false,
          }),
          { status: 200 }
        ),
    });

    const llmProvider: LlmProvider = {
      providerName: "mock",
      modelName: "mock",
      generateStructuredJson: async () => ({
        provider: "mock",
        modelName: "mock",
        latencyMs: 1,
        rawText: JSON.stringify({
          detectedLanguage: "EN",
          intent: "REATTEMPT_REQUEST",
          confidence: 0.9,
          extractedEntities: {
            requestedDateExpression: "tomorrow",
            requestedDateIso: null,
            requestedSlot: "EVENING",
            dateConfirmation: null,
            addressLine1: null,
            landmark: null,
            city: null,
            pincode: null,
            addressAppearsIncomplete: null,
            isCorrectingAddress: null,
            wantsPrepaid: null,
            askingAboutCod: null,
            prepaidConfirmed: null,
            customerConfirmation: null,
          },
          clarificationRequired: false,
          clarificationReason: null,
          suggestedResponse: "I can schedule tomorrow evening. Please confirm.",
          suggestedNextStep: "VALIDATE_DATE",
          safetyFlags: {
            promptInjectionDetected: false,
            refundOrDiscountRequested: false,
            abuseDetected: false,
            optOutDetected: false,
            unsupportedPromiseAttempted: false,
          },
          reasoning: "Customer requested tomorrow evening",
        }),
      }),
    };

    const orchestrator = new AgentOrchestrator(llmProvider, { mlClient });
    const res = await orchestrator.processCustomerMessage({
      context: {
        brandId: "b1",
        conversationId: "c1",
        conversationStatus: ConversationStatus.OPEN,
        currentState: "NDR_RECEIVED",
        ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        courierRemark: null,
        shipmentStatus: ShipmentStatus.NDR_OPEN,
        paymentMode: PaymentMode.COD,
        city: "Bengaluru",
        detectedLanguage: LanguageCode.EN,
        pendingQuestion: null,
        confirmedState: {
          requestedDateIso: null,
          requestedSlot: null,
          addressLine1: null,
          landmark: null,
          city: null,
          pincode: null,
          paymentPreference: null,
          isConfirmedByCustomer: false,
        },
        recentMessages: [],
      },
      customerMessage: "Tomorrow evening please",
    });

    expect(res.metadata.mlIntentPrediction?.predictedIntent).toBe("REQUEST_REATTEMPT");
    expect(res.output.intent).toBe("REATTEMPT_REQUEST");

    // Deterministic STOP still fires without calling ML or LLM
    const stopRes = await orchestrator.processCustomerMessage({
      context: {
        brandId: "b1",
        conversationId: "c1",
        conversationStatus: ConversationStatus.OPEN,
        currentState: "NDR_RECEIVED",
        ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
        courierRemark: null,
        shipmentStatus: ShipmentStatus.NDR_OPEN,
        paymentMode: PaymentMode.COD,
        city: "Bengaluru",
        detectedLanguage: LanguageCode.EN,
        pendingQuestion: null,
        confirmedState: {
          requestedDateIso: null,
          requestedSlot: null,
          addressLine1: null,
          landmark: null,
          city: null,
          pincode: null,
          paymentPreference: null,
          isConfirmedByCustomer: false,
        },
        recentMessages: [],
      },
      customerMessage: "STOP",
    });
    expect(stopRes.metadata.deterministicOptOut).toBe(true);
    expect(stopRes.output.intent).toBe("OPT_OUT");
  });

  it("enriches OpsService.getShipmentDetail with mlNdrPrediction without overwriting TMS reasonCode", async () => {
    const mlClient = new MlClient({
      baseUrl: "http://127.0.0.1:8001",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            predicted_reason: "ADDRESS_ISSUE",
            probabilities: { ADDRESS_ISSUE: 0.35 },
            confidence: 0.35,
            model_name: "logistic_regression",
            model_version: "ndr-logistic_regression-v1.0.0",
            predicted_at: "2026-12-24T14:00:00Z",
            note: "Enriches authoritative TMS reason_code",
          }),
          { status: 200 }
        ),
    });

    const repo = {
      getShipmentDetail: async () => ({
        id: "ship_1",
        awb: "AWB-1",
        brandId: "b1",
        brandName: "Wakefit",
        paymentMode: PaymentMode.COD,
        codAmount: "499",
        status: ShipmentStatus.NDR_OPEN,
        maskedPhone: "****1234",
        customerDisplayName: "Customer",
        city: "Mumbai",
        state: "MH",
        pincode: "400013",
        isOptedOut: false,
        createdAt: "2026-12-24T10:00:00Z",
        updatedAt: "2026-12-24T10:00:00Z",
        ndrEvents: [
          {
            id: "ndr_1",
            externalNdrId: "EXT_1",
            reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
            courierRemark: "Phone switched off",
            attemptNo: 2,
            attemptedAt: "2026-12-24T10:00:00Z",
            processingStatus: "PENDING",
          },
        ],
        operations: [],
        latestConversation: null,
        takeovers: [],
      }),
    } as unknown as OpsRepository;

    const svc = new OpsService(repo, {} as HumanTakeoverService, mlClient);
    const detail = await svc.getShipmentDetail(["b1"], "ship_1");
    expect(detail.ndrEvents[0]?.reasonCode).toBe(NdrReasonCode.CUSTOMER_NOT_REACHABLE);
    expect(detail.mlNdrPrediction?.predictedReason).toBe("ADDRESS_ISSUE");
  });

  it("wires MlClient into DemoChatSessionService routes with safe fallback and STOP precedence", async () => {
    const mlFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            predicted_intent: "REQUEST_REATTEMPT",
            score: 0.85,
            top_alternatives: [],
            requires_clarification: false,
            detected_script: "EN",
            model_name: "tfidf_char_logreg",
            model_version: "intent-tfidf_char_logreg-v1.0.0",
            predicted_at: "2026-12-24T14:00:00Z",
            is_calibrated_probability: false,
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response("ML down", { status: 503 }));

    const mlClient = new MlClient({ baseUrl: "http://127.0.0.1:8001", fetchImpl: mlFetch });
    const secret = "demo-ml-test-secret-1234567890";
    const demoService = new DemoChatSessionService(secret, { mlClient });
    const app = createApp({
      customerChat: {
        demoService,
        chatTokenSecret: secret,
        demoModeEnabled: true,
      },
    });

    const startRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(startRes.status).toBe(201);
    const { view, accessToken } = startRes.body.data;

    // Turn 1: ML service returns 200 -> normal workflow proceeds
    const msg1 = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Tomorrow morning please", clientMessageId: "ml_demo_1" });
    expect(msg1.status).toBe(200);
    expect(mlFetch).toHaveBeenCalledTimes(1);

    // Turn 2: ML service returns 503 -> safe fallback, workflow still succeeds
    const msg2 = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Yes, confirm", clientMessageId: "ml_demo_2" });
    expect(msg2.status).toBe(200);
    expect(mlFetch).toHaveBeenCalledTimes(2);

    // Turn 3 (fresh session): STOP opt-out fires deterministically without calling ML
    const startRes2 = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(startRes2.status).toBe(201);
    const stopMsg = await request(app)
      .post(`/api/chat/conversations/${startRes2.body.data.view.conversationId}/messages`)
      .set("Authorization", `Bearer ${startRes2.body.data.accessToken}`)
      .send({ message: "STOP", clientMessageId: "ml_demo_3" });
    expect(stopMsg.status).toBe(200);
    expect(stopMsg.body.data.view.optedOut).toBe(true);
    expect(mlFetch).toHaveBeenCalledTimes(2);
  });
});
