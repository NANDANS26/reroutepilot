import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { errorHandler } from "../src/middleware/errorHandler";
import { AppError } from "../src/shared/appError";

describe("Backend foundation", () => {
  const app = createApp();

  it("GET /api/health returns 200 with structured health payload", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("ok");
    expect(res.body.data.service).toBe("dellivery-ndr-rescue-backend");
    expect(typeof res.body.data.uptimeSeconds).toBe("number");
    expect(typeof res.body.data.timestamp).toBe("string");
    expect(res.body.meta.requestId).toBeTruthy();
    expect(res.headers["x-request-id"]).toBe(res.body.meta.requestId);
  });

  it("returns structured 404 for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(res.body.meta.requestId).toBeTruthy();
  });

  it("handles malformed JSON via centralized error handler", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{invalid-json");

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("maps AppError instances cleanly without leaking stack traces", async () => {
    const testApp = express();
    testApp.get("/boom", () => {
      throw new AppError("Custom operational failure", 422, "VALIDATION_FAILED");
    });
    testApp.use(errorHandler);

    const res = await request(testApp).get("/boom");

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    expect(res.body.error.message).toBe("Custom operational failure");
    expect(res.body.stack).toBeUndefined();
  });
});
