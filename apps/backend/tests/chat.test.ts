import { Prisma } from "@prisma/client";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import {
  DemoChatSessionService,
  issueChatAccessToken,
  upsertDemoCustomerSafely,
  verifyChatAccessToken,
} from "../src/modules/chat";

const TEST_CHAT_SECRET = "test-chat-secret-at-least-16-chars";

function createTestChatApp(options: { demoModeEnabled?: boolean; rateLimitPerMinute?: number } = {}) {
  const demoService = new DemoChatSessionService(TEST_CHAT_SECRET);
  const app = createApp({
    customerChat: {
      demoService,
      chatTokenSecret: TEST_CHAT_SECRET,
      demoModeEnabled: options.demoModeEnabled ?? true,
      rateLimitPerMinute: options.rateLimitPerMinute ?? 100,
    },
  });
  return { app, demoService };
}

describe("Phase 09: Customer Chat API, Authorization & Demo Workflow", () => {
  it("issues and verifies scoped chat tokens and rejects tampered or expired tokens", () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const token = issueChatAccessToken(
      {
        conversationId: "conv_1",
        brandId: "brand_1",
        customerId: "cust_1",
        mode: "customer",
        ttlSeconds: 300,
        now,
      },
      TEST_CHAT_SECRET
    );

    const verified = verifyChatAccessToken(token, TEST_CHAT_SECRET, now);
    expect(verified.conversationId).toBe("conv_1");
    expect(verified.brandId).toBe("brand_1");
    expect(verified.customerId).toBe("cust_1");

    // Tampered token rejected
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    expect(() => verifyChatAccessToken(tampered, TEST_CHAT_SECRET, now)).toThrow(/Invalid/);

    // Expired token rejected
    const expiredAt = new Date("2026-12-22T10:06:00.000Z");
    expect(() => verifyChatAccessToken(token, TEST_CHAT_SECRET, expiredAt)).toThrow(/expired/);
  });

  it("rejects unauthorized, cross-conversation, and unconfigured chat requests safely", async () => {
    const unconfiguredApp = createApp({
      customerChat: { demoModeEnabled: false },
    });
    const unconfRes = await request(unconfiguredApp).get("/api/chat/conversations/conv_any");
    expect(unconfRes.status).toBe(503);

    const { app } = createTestChatApp();
    const noTokenRes = await request(app).get("/api/chat/conversations/conv_any");
    expect(noTokenRes.status).toBe(401);

    // Create a real demo session and try accessing a different conversation ID with its token
    const sessionRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(sessionRes.status).toBe(201);
    const { accessToken, view } = sessionRes.body.data;

    const crossConvRes = await request(app)
      .get("/api/chat/conversations/other_conv_id")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(crossConvRes.status).toBe(403);
    expect(crossConvRes.body.error.code).toBe("CONVERSATION_ACCESS_DENIED");

    // Authorized request succeeds, sets Referrer-Policy: no-referrer, and does not leak secrets
    const okRes = await request(app)
      .get(`/api/chat/conversations/${view.conversationId}`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(okRes.status).toBe(200);
    expect(okRes.headers["referrer-policy"]).toBe("no-referrer");
    const serialized = JSON.stringify(okRes.body);
    expect(serialized).not.toContain("demo-dry-run-key-never-exposed");
    expect(serialized).not.toContain("NDR_RECEIVED");
    expect(serialized).not.toContain("COLLECTING_INFO");
  });

  it("rejects query-string tokens, non-Bearer x-chat-token headers, and never leaks tokens in errors", async () => {
    const { app } = createTestChatApp();

    const queryRes = await request(app).get(
      "/api/chat/conversations/conv_any?t=secret_token_should_be_rejected"
    );
    expect(queryRes.status).toBe(400);
    expect(queryRes.body.error.code).toBe("QUERY_TOKEN_NOT_ALLOWED");
    expect(JSON.stringify(queryRes.body)).not.toContain("secret_token_should_be_rejected");

    const altHeaderRes = await request(app)
      .get("/api/chat/conversations/conv_any")
      .set("x-chat-token", "legacy_header_token");
    expect(altHeaderRes.status).toBe(401);
    expect(JSON.stringify(altHeaderRes.body)).not.toContain("legacy_header_token");
  });

  it("executes a full reattempt rescue flow with structured confirmation and duplicate message protection", async () => {
    const { app } = createTestChatApp();

    const sessionRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(sessionRes.status).toBe(201);
    const { accessToken, view: initialView } = sessionRes.body.data;
    expect(initialView.isDemo).toBe(true);
    expect(initialView.structuredPrompt.kind).toBe("REATTEMPT_SLOTS");
    expect(initialView.messages.length).toBeGreaterThanOrEqual(1);

    const validDate = initialView.structuredPrompt.availableDates[0].isoDate;
    const msgRes1 = await request(app)
      .post(`/api/chat/conversations/${initialView.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        message: `Please deliver on ${validDate} in the afternoon slot`,
        clientMessageId: "client_msg_1",
      });
    expect(msgRes1.status).toBe(200);
    expect(msgRes1.body.data.duplicateSkipped).toBe(false);
    expect(msgRes1.body.data.view.actionStage).toBe("AWAITING_CONFIRMATION");

    // Duplicate clientMessageId does not append another message
    const dupRes = await request(app)
      .post(`/api/chat/conversations/${initialView.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        message: `Please deliver on ${validDate} in the afternoon slot`,
        clientMessageId: "client_msg_1",
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.data.duplicateSkipped).toBe(true);
    expect(dupRes.body.data.view.messages.length).toBe(msgRes1.body.data.view.messages.length);

    // Customer confirms -> backend executes dry-run TMS operation and marks succeeded
    const confirmRes = await request(app)
      .post(`/api/chat/conversations/${initialView.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        message: "Yes, please confirm",
        clientMessageId: "client_msg_2",
      });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.data.view.lastOperationOutcome?.status).toBe("SUCCEEDED");
    expect(confirmRes.body.data.view.canReply).toBe(false);
  });

  it("enforces STOP opt-out immediately and blocks further automated replies", async () => {
    const { app } = createTestChatApp();
    const sessionRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "ADDRESS_ISSUE", language: "HINGLISH" });
    const { accessToken, view } = sessionRes.body.data;

    const stopRes = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "STOP", clientMessageId: "stop_1" });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.view.optedOut).toBe(true);
    expect(stopRes.body.data.view.canReply).toBe(false);
    expect(stopRes.body.data.view.actionStage).toBe("CUSTOMER_OPTED_OUT");

    // Subsequent message rejected with 409
    const afterStopRes = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Hello?", clientMessageId: "after_stop" });
    expect(afterStopRes.status).toBe(409);
    expect(afterStopRes.body.error.code).toBe("CUSTOMER_OPTED_OUT");
  });

  it("supports human assistance takeover and blocks further automated messages while paused", async () => {
    const { app } = createTestChatApp();
    const sessionRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "OTHER", language: "TA" });
    const { accessToken, view } = sessionRes.body.data;

    const takeoverRes = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/human-takeover`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ reason: "Customer requested specialist" });
    expect(takeoverRes.status).toBe(200);
    expect(takeoverRes.body.data.view.humanTakeover.active).toBe(true);
    expect(takeoverRes.body.data.view.canReply).toBe(false);
    expect(takeoverRes.body.data.view.actionStage).toBe("HUMAN_TAKEOVER_REQUESTED");

    const blockedMsgRes = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "Any update?", clientMessageId: "after_takeover" });
    expect(blockedMsgRes.status).toBe(409);
    expect(blockedMsgRes.body.error.code).toBe("HUMAN_TAKEOVER_ACTIVE");
  });

  it("validates invalid payloads and enforces per-conversation rate limiting", async () => {
    const { app } = createTestChatApp({ rateLimitPerMinute: 4 });
    const sessionRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "COD_NOT_READY" });
    const { accessToken, view } = sessionRes.body.data;

    const emptyRes = await request(app)
      .post(`/api/chat/conversations/${view.conversationId}/messages`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ message: "   " });
    expect(emptyRes.status).toBe(400);

    // Exhaust rate limit
    await request(app)
      .get(`/api/chat/conversations/${view.conversationId}`)
      .set("Authorization", `Bearer ${accessToken}`);
    await request(app)
      .get(`/api/chat/conversations/${view.conversationId}`)
      .set("Authorization", `Bearer ${accessToken}`);
    await request(app)
      .get(`/api/chat/conversations/${view.conversationId}`)
      .set("Authorization", `Bearer ${accessToken}`);
    const rateLimitedRes = await request(app)
      .get(`/api/chat/conversations/${view.conversationId}`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.body.error.code).toBe("RATE_LIMITED");
  });
});

describe("Demo customer collision-safe upsert", () => {
  function createInMemoryCustomerDb(options: { simulateRaceOnFirstInsert?: boolean } = {}) {
    const rows = new Map<string, { id: string; brandId: string; phoneHash: string; displayName: string | null }>();
    let seq = 0;
    let simulatedRace = options.simulateRaceOnFirstInsert ?? false;

    return {
      rows,
      customer: {
        upsert: async (args: {
          where: { brandId_phoneHash: { brandId: string; phoneHash: string } };
          create: { brandId: string; phoneHash: string; displayName?: string };
        }) => {
          const key = `${args.where.brandId_phoneHash.brandId}::${args.where.brandId_phoneHash.phoneHash}`;
          if (simulatedRace) {
            simulatedRace = false;
            rows.set(key, {
              id: `cust_race_${++seq}`,
              brandId: args.create.brandId,
              phoneHash: args.create.phoneHash,
              displayName: args.create.displayName ?? null,
            });
            throw new Prisma.PrismaClientKnownRequestError(
              "Unique constraint failed on the fields: (brand_id, phone_hash)",
              { code: "P2002", clientVersion: "test" }
            );
          }
          const existing = rows.get(key);
          if (existing) return existing;
          const created = {
            id: `cust_${++seq}`,
            brandId: args.create.brandId,
            phoneHash: args.create.phoneHash,
            displayName: args.create.displayName ?? null,
          };
          rows.set(key, created);
          return created;
        },
        findUnique: async (args: {
          where: { brandId_phoneHash: { brandId: string; phoneHash: string } };
        }) => {
          const key = `${args.where.brandId_phoneHash.brandId}::${args.where.brandId_phoneHash.phoneHash}`;
          return rows.get(key) ?? null;
        },
      },
    };
  }

  it("creates a new customer, reuses existing customer on repeated requests, and isolates brands", async () => {
    const db = createInMemoryCustomerDb();

    const c1 = await upsertDemoCustomerSafely(db as never, {
      brandId: "brand_a",
      phoneHash: "hash_1",
      displayName: "Demo Customer",
    });
    const c1Again = await upsertDemoCustomerSafely(db as never, {
      brandId: "brand_a",
      phoneHash: "hash_1",
      displayName: "Demo Customer",
    });
    const cBrandB = await upsertDemoCustomerSafely(db as never, {
      brandId: "brand_b",
      phoneHash: "hash_1",
      displayName: "Demo Customer",
    });

    expect(c1Again.id).toBe(c1.id);
    expect(cBrandB.id).not.toBe(c1.id);
    expect(db.rows.size).toBe(2);
  });

  it("handles recoverable P2002 unique-constraint conflicts by reusing the winning customer", async () => {
    const db = createInMemoryCustomerDb({ simulateRaceOnFirstInsert: true });

    const customer = await upsertDemoCustomerSafely(db as never, {
      brandId: "brand_a",
      phoneHash: "hash_race",
    });

    expect(customer.id).toBe("cust_race_1");
    expect(db.rows.size).toBe(1);
  });

  it("rethrows non-recoverable database errors without retrying", async () => {
    let calls = 0;
    const db = {
      customer: {
        upsert: async () => {
          calls += 1;
          throw new Prisma.PrismaClientKnownRequestError("Foreign key constraint failed", {
            code: "P2003",
            clientVersion: "test",
          });
        },
        findUnique: async () => null,
      },
    };

    await expect(
      upsertDemoCustomerSafely(db as never, {
        brandId: "brand_missing",
        phoneHash: "hash_fk",
      })
    ).rejects.toThrow("Foreign key constraint failed");
    expect(calls).toBe(1);
  });

  it("supports concurrent demo session creation for the same brand without unique-constraint errors", async () => {
    const { app } = createTestChatApp({ rateLimitPerMinute: 100 });
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post("/api/chat/demo/sessions")
          .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" })
      )
    );

    const conversationIds = new Set<string>();
    const awbs = new Set<string>();
    for (const res of responses) {
      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      conversationIds.add(res.body.data.view.conversationId);
      awbs.add(res.body.data.view.shipment.awb);
    }

    expect(conversationIds.size).toBe(10);
    expect(awbs.size).toBe(10);
  });
});

describe("Production-Safe Public Sandbox (/api/chat/sandbox/*)", () => {
  it("allows synthetic sandbox sessions when DEMO_MODE_ENABLED is false while keeping /demo disabled and enforcing rate limits", async () => {
    const sandboxSecret = "test-sandbox-secret-at-least-32-characters";
    const sandboxService = new DemoChatSessionService(sandboxSecret, {
      mode: "sandbox",
    });

    const app = createApp({
      customerChat: {
        sandboxService,
        chatTokenSecret: sandboxSecret,
        demoModeEnabled: false,
        publicSandboxEnabled: true,
        sandboxRateLimitPerMinute: 3,
      },
    });

    // 1. Legacy unrestricted /demo/sessions must remain 403 DEMO_MODE_DISABLED
    const demoRes = await request(app)
      .post("/api/chat/demo/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(demoRes.status).toBe(403);
    expect(demoRes.body.error.code).toBe("DEMO_MODE_DISABLED");

    // 2. Invalid sandbox input returns 400
    const badRes = await request(app)
      .post("/api/chat/sandbox/sessions")
      .send({ scenario: "UNKNOWN_SCENARIO" });
    expect(badRes.status).toBe(400);

    // 3. Valid sandbox session creation succeeds (isolated in-memory synthetic shipment)
    const createRes = await request(app)
      .post("/api/chat/sandbox/sessions")
      .send({ scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.isSandbox).toBe(true);
    expect(createRes.body.data.view.shipment.awb).toMatch(/^(DEMO-AWB-|RP-DEMO-)/);
    expect(createRes.body.data.view.isDemo).toBe(true);

    const token = createRes.body.data.accessToken as string;
    const convId = createRes.body.data.view.conversationId as string;

    // 4. Customer message works with sandbox token and enforces safety/STOP policy
    const msgRes = await request(app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${token}`)
      .send({ message: "STOP", clientMessageId: "sbx_stop_1" });
    expect(msgRes.status).toBe(200);
    expect(msgRes.body.data.view.optedOut).toBe(true);
    expect(msgRes.body.data.view.canReply).toBe(false);
    expect(msgRes.body.data.view.actionStage).toBe("CUSTOMER_OPTED_OUT");

    // 4b. Subsequent sandbox session for a new visitor is NOT blocked by previous session's STOP
    const isolatedRes = await request(app)
      .post("/api/chat/sandbox/sessions")
      .send({ scenario: "COD_NOT_READY", language: "EN" });
    expect(isolatedRes.status).toBe(201);
    expect(isolatedRes.body.data.view.optedOut).toBe(false);

    // 5. Journey & reset work on /sandbox/* for sandbox token, and reject /demo/*
    const journeyRes = await request(app)
      .get(`/api/chat/sandbox/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${token}`);
    expect(journeyRes.status).toBe(200);
    expect(journeyRes.body.data.journey.isSynthetic).toBe(true);

    const demoJourneyRes = await request(app)
      .get(`/api/chat/demo/conversations/${convId}/journey`)
      .set("Authorization", `Bearer ${token}`);
    expect(demoJourneyRes.status).toBe(403);

    // 6. Rate limiting triggers 429 after 2 requests in 60s (badRes + createRes already used 2)
    const rateLimited = await request(app)
      .post("/api/chat/sandbox/sessions")
      .send({ scenario: "ADDRESS_ISSUE", language: "EN" });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.body.error.code).toBe("RATE_LIMITED");
  });

  it("returns 200 NOT_READY on /api/chat/sandbox/ml/* when ML_SERVICE_URL is unconfigured while keeping /demo/ml/* at 403", async () => {
    const sandboxSecret = "test-sandbox-secret-at-least-32-characters";
    const sandboxService = new DemoChatSessionService(sandboxSecret, { mode: "sandbox" });
    const app = createApp({
      customerChat: {
        sandboxService,
        chatTokenSecret: sandboxSecret,
        demoModeEnabled: false,
        publicSandboxEnabled: true,
      },
    });

    const legacyBandit = await request(app).get("/api/chat/demo/ml/bandit/state");
    expect(legacyBandit.status).toBe(403);

    const legacyPred = await request(app).post("/api/chat/demo/ml/predict-recovery").send({});
    expect(legacyPred.status).toBe(403);

    const sbxBandit = await request(app).get("/api/chat/sandbox/ml/bandit/state");
    expect(sbxBandit.status).toBe(200);
    expect(sbxBandit.body.data).toEqual({ available: false, status: "NOT_READY", bandit: null });

    const sbxPred = await request(app).post("/api/chat/sandbox/ml/predict-recovery").send({});
    expect(sbxPred.status).toBe(200);
    expect(sbxPred.body.data).toEqual({ available: false, status: "NOT_READY", prediction: null });
  });
});
