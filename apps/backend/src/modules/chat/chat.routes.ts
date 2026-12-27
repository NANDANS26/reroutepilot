import { LanguageCode } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { RequestWithId } from "../../middleware/requestLogger";
import { sendSuccess } from "../../shared/apiResponse";
import { AppError } from "../../shared/appError";
import type { MlClient } from "../ml";
import type { DemoChatSessionService } from "./chat.demo";
import type { CustomerChatService } from "./chat.service";
import { verifyChatAccessToken, type ScopedChatTokenPayload } from "./chat.token";

export interface CustomerChatRoutesDeps {
  chatService?: CustomerChatService;
  demoService?: DemoChatSessionService;
  sandboxService?: DemoChatSessionService;
  mlClient?: MlClient;
  chatTokenSecret?: string;
  demoModeEnabled?: boolean;
  publicSandboxEnabled?: boolean;
  rateLimitPerMinute?: number;
  sandboxRateLimitPerMinute?: number;
}

const sendMessageSchema = z.object({
  message: z.string().trim().min(1, "Message cannot be empty.").max(1000, "Message is too long."),
  clientMessageId: z.string().trim().min(1).max(128).optional(),
});

const humanTakeoverSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

const createDemoSessionSchema = z.object({
  scenario: z.enum([
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "FUTURE_DELIVERY_REQUESTED",
    "COD_NOT_READY",
    "CUSTOMER_REFUSED",
    "OTHER",
  ]),
  language: z.nativeEnum(LanguageCode).optional(),
});

interface AuthenticatedChatRequest extends RequestWithId {
  chatAuth?: ScopedChatTokenPayload;
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.header("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    return token || null;
  }
  return null;
}

export function createCustomerChatRouter(deps: CustomerChatRoutesDeps): Router {
  const router = Router();
  const limitPerMin = deps.rateLimitPerMinute ?? 30;
  const sandboxLimitPerMin = deps.sandboxRateLimitPerMinute ?? 15;
  const rateBuckets = new Map<string, number[]>();

  function enforceRateLimit(req: Request, scopeKey: string, maxRequests = limitPerMin): void {
    const now = Date.now();
    const ip = req.ip || "unknown";
    const key = `${ip}:${scopeKey}`;
    const windowStart = now - 60_000;
    const recent = (rateBuckets.get(key) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= maxRequests) {
      throw new AppError(
        "Too many chat requests. Please wait a moment and try again.",
        429,
        "RATE_LIMITED"
      );
    }
    recent.push(now);
    rateBuckets.set(key, recent);
  }

  function resolveServiceForMode(mode: "customer" | "demo" | "sandbox"): CustomerChatService {
    if (mode === "sandbox") {
      if (!deps.publicSandboxEnabled || !deps.sandboxService) {
        throw new AppError("Public sandbox mode is disabled.", 403, "SANDBOX_DISABLED");
      }
      return deps.sandboxService.chatService;
    }
    if (mode === "demo") {
      if (!deps.demoModeEnabled || !deps.demoService) {
        throw new AppError("Demo chat mode is disabled.", 403, "DEMO_MODE_DISABLED");
      }
      return deps.demoService.chatService;
    }
    if (!deps.chatService) {
      throw new AppError(
        "Customer chat service is unavailable in this environment.",
        503,
        "CHAT_SERVICE_UNAVAILABLE"
      );
    }
    return deps.chatService;
  }

  function requireScopedChatAuth(
    req: AuthenticatedChatRequest,
    _res: Response,
    next: NextFunction
  ): void {
    try {
      if (typeof req.query.t === "string" || typeof req.query.token === "string") {
        throw new AppError(
          "Conversation access tokens must be sent in the Authorization header, not in URL query parameters.",
          400,
          "QUERY_TOKEN_NOT_ALLOWED"
        );
      }

      if (!deps.chatTokenSecret) {
        throw new AppError(
          "Customer chat authentication is not configured.",
          503,
          "CHAT_TOKEN_UNCONFIGURED"
        );
      }

      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError("Conversation access token is required.", 401, "UNAUTHORIZED");
      }

      const payload = verifyChatAccessToken(token, deps.chatTokenSecret);
      const targetConversationId = String(req.params.conversationId || "").trim();
      if (!targetConversationId || payload.conversationId !== targetConversationId) {
        throw new AppError(
          "Access denied for this conversation.",
          403,
          "CONVERSATION_ACCESS_DENIED"
        );
      }

      req.chatAuth = payload;
      next();
    } catch (err) {
      next(err);
    }
  }

  function resolveSandboxOrDemoContext(target: "demo" | "sandbox"): {
    enabled: boolean;
    service?: DemoChatSessionService;
    disabledError: AppError;
    limit: number;
  } {
    if (target === "sandbox") {
      return {
        enabled: Boolean(deps.publicSandboxEnabled && deps.sandboxService),
        service: deps.sandboxService,
        disabledError: new AppError("Public sandbox mode is disabled.", 403, "SANDBOX_DISABLED"),
        limit: sandboxLimitPerMin,
      };
    }
    return {
      enabled: Boolean(deps.demoModeEnabled && deps.demoService),
      service: deps.demoService,
      disabledError: new AppError("Synthetic demo mode is disabled.", 403, "DEMO_MODE_DISABLED"),
      limit: limitPerMin,
    };
  }

  function registerInteractiveRoutes(prefix: "demo" | "sandbox"): void {
    router.post(`/${prefix}/sessions`, async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveSandboxOrDemoContext(prefix);
        if (!ctx.enabled || !ctx.service) {
          throw ctx.disabledError;
        }
        enforceRateLimit(req, `${prefix}_session`, ctx.limit);

        const parsed = createDemoSessionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError("Invalid demo session parameters.", 400, "VALIDATION_ERROR");
        }

        const result = await ctx.service.createDemoSession(parsed.data);
        sendSuccess(res, { ...result, isSandbox: prefix === "sandbox" }, 201, req.requestId);
      } catch (err) {
        next(err);
      }
    });

    router.get(
      `/${prefix}/conversations/:conversationId/journey`,
      requireScopedChatAuth,
      async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
        try {
          const auth = req.chatAuth!;
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (auth.mode !== prefix || !ctx.enabled || !ctx.service) {
            throw ctx.disabledError;
          }
          const journey = await ctx.service.getDemoJourneyView({
            conversationId: auth.conversationId,
            brandId: auth.brandId,
            customerId: auth.customerId,
          });
          if (!journey) {
            throw new AppError("Conversation not found.", 404, "NOT_FOUND");
          }
          sendSuccess(res, { journey }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );

    router.post(
      `/${prefix}/conversations/:conversationId/failure-simulation`,
      requireScopedChatAuth,
      async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
        try {
          const auth = req.chatAuth!;
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (auth.mode !== prefix || !ctx.enabled || !ctx.service) {
            throw ctx.disabledError;
          }
          const parsed = failureSimSchema.safeParse(req.body ?? {});
          if (!parsed.success) {
            throw new AppError("Invalid failure simulation mode.", 400, "VALIDATION_ERROR");
          }
          const mode = await ctx.service.setFailureSimulation({
            conversationId: auth.conversationId,
            brandId: auth.brandId,
            customerId: auth.customerId,
            mode: parsed.data.mode,
          });
          if (!mode) {
            throw new AppError("Conversation not found.", 404, "NOT_FOUND");
          }
          sendSuccess(res, { failureSimulation: mode, isSynthetic: true }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );

    router.post(
      `/${prefix}/conversations/:conversationId/reset`,
      requireScopedChatAuth,
      async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
        try {
          const auth = req.chatAuth!;
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (auth.mode !== prefix || !ctx.enabled || !ctx.service) {
            throw ctx.disabledError;
          }
          const result = await ctx.service.resetDemoSession({
            conversationId: auth.conversationId,
            brandId: auth.brandId,
            customerId: auth.customerId,
          });
          if (result.conflict) {
            throw new AppError("Cannot reset while a TMS operation is IN_PROGRESS.", 409, "CONFLICT");
          }
          if (!result.reset) {
            throw new AppError("Conversation not found.", 404, "NOT_FOUND");
          }
          sendSuccess(res, { reset: true }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );
  }

  const failureSimSchema = z.object({
    mode: z.enum(["NONE", "TMS_FAILURE", "TMS_TIMEOUT", "INVALID_SLOT", "ADDRESS_REJECTED"]),
  });

  registerInteractiveRoutes("demo");
  registerInteractiveRoutes("sandbox");

  function registerMlRoutes(prefix: "demo" | "sandbox"): void {
    router.post(
      `/${prefix}/ml/predict-recovery`,
      async (req: RequestWithId, res: Response, next: NextFunction) => {
        try {
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (!ctx.enabled) {
            throw ctx.disabledError;
          }
          enforceRateLimit(req, `${prefix}_ml`, ctx.limit);
          if (!deps.mlClient || !deps.mlClient.isConfigured()) {
            if (prefix === "sandbox") {
              sendSuccess(
                res,
                { available: false, status: "NOT_READY", prediction: null },
                200,
                req.requestId
              );
              return;
            }
            throw new AppError(
              "Python ML service URL is not configured.",
              503,
              "ML_SERVICE_UNAVAILABLE"
            );
          }
          const body = (req.body ?? {}) as Record<string, unknown>;
          const result = await deps.mlClient.predictSimulatedRecovery(
            {
              brand: typeof body.brand === "string" ? body.brand : "DEMO_APPAREL",
              ndrReason: typeof body.ndrReason === "string" ? body.ndrReason : "CUSTOMER_NOT_REACHABLE",
              paymentMode: body.paymentMode === "PREPAID" ? "PREPAID" : "COD",
              codAmount: typeof body.codAmount === "number" ? body.codAmount : 999,
              attemptNo: typeof body.attemptNo === "number" ? body.attemptNo : 1,
              city: typeof body.city === "string" ? body.city : "Bengaluru",
              pincode: typeof body.pincode === "string" ? body.pincode : "560001",
              recoveryAction:
                typeof body.recoveryAction === "string" ? body.recoveryAction : "SCHEDULE_REATTEMPT",
            },
            req.requestId
          );
          if (!result) {
            if (prefix === "sandbox") {
              sendSuccess(
                res,
                { available: false, status: "NOT_READY", prediction: null },
                200,
                req.requestId
              );
              return;
            }
            throw new AppError(
              "ML inference service is unreachable or simulation artifact is not loaded.",
              503,
              "ML_SERVICE_UNAVAILABLE"
            );
          }
          sendSuccess(res, { available: true, status: "READY", prediction: result }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );

    router.get(
      `/${prefix}/ml/bandit/state`,
      async (req: RequestWithId, res: Response, next: NextFunction) => {
        try {
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (!ctx.enabled) {
            throw ctx.disabledError;
          }
          enforceRateLimit(req, `${prefix}_ml`, ctx.limit);
          if (!deps.mlClient || !deps.mlClient.isConfigured()) {
            if (prefix === "sandbox") {
              sendSuccess(
                res,
                { available: false, status: "NOT_READY", bandit: null },
                200,
                req.requestId
              );
              return;
            }
            throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          const state = await deps.mlClient.getBanditSimulationState(req.requestId);
          if (!state) {
            if (prefix === "sandbox") {
              sendSuccess(
                res,
                { available: false, status: "NOT_READY", bandit: null },
                200,
                req.requestId
              );
              return;
            }
            throw new AppError("ML bandit service is unreachable.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          sendSuccess(res, { available: true, status: "READY", bandit: state }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );

    router.post(
      `/${prefix}/ml/bandit/step`,
      async (req: RequestWithId, res: Response, next: NextFunction) => {
        try {
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (!ctx.enabled) {
            throw ctx.disabledError;
          }
          enforceRateLimit(req, `${prefix}_ml`, ctx.limit);
          if (!deps.mlClient || !deps.mlClient.isConfigured()) {
            throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          const body = (req.body ?? {}) as Record<string, unknown>;
          const result = await deps.mlClient.stepBanditSimulation(
            {
              scenario: typeof body.scenario === "string" ? body.scenario : "CUSTOMER_NOT_REACHABLE",
              paymentMode: body.paymentMode === "PREPAID" ? "PREPAID" : "COD",
              attemptNo: typeof body.attemptNo === "number" ? body.attemptNo : 1,
              customerEngaged: typeof body.customerEngaged === "boolean" ? body.customerEngaged : true,
              requestedSunday: typeof body.requestedSunday === "boolean" ? body.requestedSunday : false,
              optedOut: typeof body.optedOut === "boolean" ? body.optedOut : false,
              humanSupportRequested:
                typeof body.humanSupportRequested === "boolean" ? body.humanSupportRequested : false,
              city: typeof body.city === "string" ? body.city : "Bengaluru",
              seed: typeof body.seed === "number" ? body.seed : undefined,
            },
            req.requestId
          );
          if (!result) {
            throw new AppError("ML bandit service is unreachable.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          sendSuccess(res, { step: result }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );

    router.post(
      `/${prefix}/ml/bandit/batch`,
      async (req: RequestWithId, res: Response, next: NextFunction) => {
        try {
          const ctx = resolveSandboxOrDemoContext(prefix);
          if (!ctx.enabled) {
            throw ctx.disabledError;
          }
          enforceRateLimit(req, `${prefix}_ml`, ctx.limit);
          if (!deps.mlClient || !deps.mlClient.isConfigured()) {
            throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          const body = (req.body ?? {}) as Record<string, unknown>;
          const result = await deps.mlClient.batchBanditSimulation(
            {
              nSteps: typeof body.nSteps === "number" ? body.nSteps : 25,
              seed: typeof body.seed === "number" ? body.seed : 42,
            },
            req.requestId
          );
          if (!result) {
            throw new AppError("ML bandit service is unreachable.", 503, "ML_SERVICE_UNAVAILABLE");
          }
          sendSuccess(res, { batch: result }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );
  }

  registerMlRoutes("demo");
  registerMlRoutes("sandbox");

  router.get(
    "/conversations/:conversationId",
    requireScopedChatAuth,
    async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.chatAuth!;
        enforceRateLimit(req, auth.conversationId);
        const service = resolveServiceForMode(auth.mode);
        const view = await service.getConversationView({
          conversationId: auth.conversationId,
          brandId: auth.brandId,
          customerId: auth.customerId,
          mode: auth.mode,
        });
        sendSuccess(res, { view }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/conversations/:conversationId/messages",
    requireScopedChatAuth,
    async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.chatAuth!;
        enforceRateLimit(req, auth.conversationId);
        const parsed = sendMessageSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            parsed.error.issues[0]?.message ?? "Invalid message payload.",
            400,
            "VALIDATION_ERROR"
          );
        }

        const service = resolveServiceForMode(auth.mode);
        const result = await service.sendCustomerMessage({
          conversationId: auth.conversationId,
          brandId: auth.brandId,
          customerId: auth.customerId,
          mode: auth.mode,
          message: parsed.data.message,
          clientMessageId: parsed.data.clientMessageId,
          correlationId: req.requestId,
        });
        sendSuccess(res, result, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/conversations/:conversationId/human-takeover",
    requireScopedChatAuth,
    async (req: AuthenticatedChatRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.chatAuth!;
        enforceRateLimit(req, auth.conversationId);
        const parsed = humanTakeoverSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError("Invalid human assistance request.", 400, "VALIDATION_ERROR");
        }

        const service = resolveServiceForMode(auth.mode);
        const view = await service.requestHumanAssistance({
          conversationId: auth.conversationId,
          brandId: auth.brandId,
          customerId: auth.customerId,
          mode: auth.mode,
          reason: parsed.data.reason,
        });
        sendSuccess(res, { view }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
