import cors from "cors";
import express, { type Express } from "express";
import { env, resolveCorsAllowedOrigins } from "./config/env";
import { errorHandler } from "./middleware/errorHandler";
import { notFoundHandler } from "./middleware/notFoundHandler";
import { requestLogger, type RequestWithId } from "./middleware/requestLogger";
import {
  createCustomerChatRouter,
  type CustomerChatRoutesDeps,
} from "./modules/chat";
import {
  createEvalConversationRouter,
  type EvalConversationRoutesDeps,
} from "./modules/eval";
import {
  createCarrierWebhookRouter,
  type CarrierWebhookDeps,
} from "./modules/intelligence";
import { createOpsRouter, type OpsRoutesDeps } from "./modules/ops";
import {
  createInternalOperationsRouter,
  type InternalRoutesDeps,
} from "./modules/takeover";
import { sendSuccess } from "./shared/apiResponse";

export interface AppOptions {
  internalOperations?: InternalRoutesDeps;
  customerChat?: CustomerChatRoutesDeps;
  ops?: OpsRoutesDeps;
  evalConversation?: EvalConversationRoutesDeps;
  carrierWebhook?: CarrierWebhookDeps;
  readinessCheck?: () => Promise<boolean>;
  corsOrigins?: string[];
}

export function createApp(options: AppOptions = {}): Express {
  const app = express();

  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-site");
    if (env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  const allowedOrigins = options.corsOrigins ?? resolveCorsAllowedOrigins(env);
  app.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Request-Id",
        "Idempotency-Key",
      ],
      credentials: false,
    })
  );

  app.use(
    express.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        (req as RequestWithId & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use(requestLogger);

  app.get("/api/health", (req: RequestWithId, res) => {
    sendSuccess(
      res,
      {
        status: "ok",
        service: "dellivery-ndr-rescue-backend",
        environment: env.NODE_ENV,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      200,
      req.requestId
    );
  });

  app.get("/api/ready", async (req: RequestWithId, res) => {
    if (!options.readinessCheck) {
      if (env.NODE_ENV === "production") {
        res.status(503).json({
          success: false,
          error: { code: "READINESS_FAILED", message: "Service dependencies are not configured." },
          meta: { requestId: req.requestId, timestamp: new Date().toISOString() },
        });
        return;
      }
      sendSuccess(
        res,
        {
          status: "ready",
          database: "not_configured",
          timestamp: new Date().toISOString(),
        },
        200,
        req.requestId
      );
      return;
    }

    try {
      const ok = await options.readinessCheck();
      if (!ok) {
        res.status(503).json({
          success: false,
          error: { code: "READINESS_FAILED", message: "Service dependencies are not ready." },
          meta: { requestId: req.requestId, timestamp: new Date().toISOString() },
        });
        return;
      }
      sendSuccess(
        res,
        {
          status: "ready",
          database: "connected",
          timestamp: new Date().toISOString(),
        },
        200,
        req.requestId
      );
    } catch {
      res.status(503).json({
        success: false,
        error: { code: "READINESS_FAILED", message: "Service dependencies are not ready." },
        meta: { requestId: req.requestId, timestamp: new Date().toISOString() },
      });
    }
  });

  if (options.customerChat) {
    app.use("/api/chat", createCustomerChatRouter(options.customerChat));
  }

  if (options.ops) {
    app.use("/api/ops", createOpsRouter(options.ops));
  }

  if (options.evalConversation) {
    app.use("/api/eval", createEvalConversationRouter(options.evalConversation));
  }

  if (options.internalOperations) {
    app.use("/api/internal", createInternalOperationsRouter(options.internalOperations));
  }

  if (options.carrierWebhook) {
    app.use("/api/webhooks", createCarrierWebhookRouter(options.carrierWebhook));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
