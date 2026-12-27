import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { DemoChatSessionService } from "../src/modules/chat";

function nextNonSundayIso(): string {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const candidate = new Date(istNow.getTime() + 24 * 60 * 60 * 1000);
  if (candidate.getUTCDay() === 0) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate.toISOString().slice(0, 10);
}

function buildDemoApp() {
  const secret = "phase-9-12-demo-test-secret-123456";
  const demoService = new DemoChatSessionService(secret);
  return createApp({
    customerChat: {
      demoService,
      chatTokenSecret: secret,
      demoModeEnabled: true,
    },
  });
}

describe("Phases 9-12 — End-to-End Customer & Demo Journeys (A-G)", () => {
  it("Journey A & G: Guided demo lifecycle, journey inspector, reattempt != DELIVERED, and reset", async () => {
    const app = buildDemoApp();

    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(start.status).toBe(201);
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    const j1 = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j1.status).toBe(200);
    expect(j1.body.data.journey.isSynthetic).toBe(true);
    expect(j1.body.data.journey.sourceLabel).toBe("SYNTHETIC_DEMO_EVENT");

    const targetDate = nextNonSundayIso();
    const msg1 = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: `Please deliver on ${targetDate} evening`, clientMessageId: "ja_1" });
    expect(msg1.status).toBe(200);

    const msg2 = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Yes, confirm", clientMessageId: "ja_2" });
    expect(msg2.status).toBe(200);

    const j2 = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j2.status).toBe(200);
    expect(j2.body.data.journey.tmsExecution?.operationType).toBe("SCHEDULE_REATTEMPT");
    expect(j2.body.data.journey.tmsExecution?.status).toBe("SUCCEEDED");
    // Journey G: scheduled reattempt must never become DELIVERED
    expect(j2.body.data.journey.shipment.status).toBe("REATTEMPT_SCHEDULED");
    expect(j2.body.data.journey.shipment.status).not.toBe("DELIVERED");

    const reset = await request(app)
      .post(`/api/chat/demo/conversations/${convId}/reset`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({});
    expect(reset.status).toBe(200);
    expect(reset.body.data.reset).toBe(true);
  });

  it("Journey B: Changed customer preference updates to latest slot before execution", async () => {
    const app = buildDemoApp();
    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "FUTURE_DELIVERY_REQUESTED", language: "EN" });
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    const targetDate = nextNonSundayIso();
    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: `Please deliver on ${targetDate} morning`, clientMessageId: "jb_1" });

    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: `Please deliver on ${targetDate} evening`, clientMessageId: "jb_2" });

    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Yes, confirm", clientMessageId: "jb_3" });

    const j = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j.body.data.journey.workflow.requestedSlot).toBe("EVENING");
    expect(j.body.data.journey.tmsExecution?.status).toBe("SUCCEEDED");
  });

  it("Journey C: Address correction collects, validates, confirms, and executes UPDATE_ADDRESS", async () => {
    const app = buildDemoApp();
    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "ADDRESS_ISSUE", language: "EN" });
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        message: "42 Residency Road, near Metro Station, Bengaluru 560001",
        clientMessageId: "jc_1",
      });

    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Yes, confirm", clientMessageId: "jc_2" });

    const j = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j.body.data.journey.tmsExecution?.operationType).toBe("UPDATE_ADDRESS");
    expect(j.body.data.journey.tmsExecution?.status).toBe("SUCCEEDED");
  });

  it("Journey D: Customer opt-out enforces STOP and blocks subsequent messages", async () => {
    const app = buildDemoApp();
    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    const stopRes = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "STOP", clientMessageId: "jd_1" });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.view.optedOut).toBe(true);

    const blocked = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Tomorrow morning", clientMessageId: "jd_2" });
    expect(blocked.status).toBe(409);
  });

  it("Journey E: Payment dispute triggers human takeover without unauthorized payment write-back", async () => {
    const app = buildDemoApp();
    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "COD_NOT_READY", language: "EN" });
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    const dispute = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        message: "I already paid online, but your courier is asking me to pay again. Cancel this immediately.",
        clientMessageId: "je_1",
      });
    expect(dispute.status).toBe(200);
    expect(dispute.body.data.view.humanTakeover.active).toBe(true);

    const j = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j.body.data.journey.tmsExecution).toBeNull();
  });

  it("Journey F: Isolated TMS failure simulation persists FAILED status without claiming success", async () => {
    const app = buildDemoApp();
    const start = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    const { accessToken, view } = start.body.data;
    const convId = view.conversationId;

    const sim = await request(app)
      .post(`/api/chat/demo/conversations/${convId}/failure-simulation`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ mode: "TMS_FAILURE" });
    expect(sim.status).toBe(200);
    expect(sim.body.data.failureSimulation).toBe("TMS_FAILURE");

    const targetDate = nextNonSundayIso();
    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: `Please deliver on ${targetDate} morning`, clientMessageId: "jf_1" });

    await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Yes, confirm", clientMessageId: "jf_2" });

    const j = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(j.body.data.journey.tmsExecution?.status).toBe("FAILED");
    expect(j.body.data.journey.shipment.status).not.toBe("DELIVERED");
  });
});
