import {
  ConversationStatus,
  HumanTakeoverStatus,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  OutcomeVerificationStatus,
  RecoveryActionCode,
  ShipmentOperationType,
  ShipmentStatus,
} from "@prisma/client";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { RequestWithId } from "../../middleware/requestLogger";
import { sendSuccess } from "../../shared/apiResponse";
import { AppError } from "../../shared/appError";
import { createEvalHandlers, type EvalRoutesDeps } from "../eval";
import type {
  HistoricalOutcomeImporter,
  OperatorIntelligenceService,
  RecoveryOutcomeService,
  SchedulingService,
  TmsOutcomeCollectorService,
} from "../intelligence";
import type { MlClient } from "../ml";
import type { NdrSyncResult, NdrSyncStateSummary } from "../ndr";
import {
  issueOpsSessionToken,
  resolveAuthorizedBrandScope,
  verifyAccessCodeConstantTime,
  verifyOpsSessionToken,
  type OpsOperatorRecord,
  type OpsSessionPayload,
} from "./ops.auth";
import type { OpsService } from "./ops.service";

export interface OpsRoutesDeps {
  opsService?: OpsService;
  evalDeps?: EvalRoutesDeps;
  opsAuthSecret?: string;
  /**
   * Development/demo shared access code (never valid for production login).
   */
  opsAccessCode?: string;
  /**
   * Trusted server-side operator directory mapping operatorId -> authorized brand scope.
   * When provided, login and every authenticated request resolve brand permissions strictly from here.
   */
  operatorDirectory?: OpsOperatorRecord[];
  opsSessionTtlSeconds?: number;
  nodeEnv?: string;
  rateLimitPerMinute?: number;
  ndrSync?: {
    getStatus: () => NdrSyncStateSummary;
    sync: (opts: {
      statusFilter?: "open" | "closed";
      startPage?: number;
      maxPages?: number;
      perPage?: number;
      correlationId?: string;
    }) => Promise<{
      syncStatus: NdrSyncStateSummary;
      result?: NdrSyncResult;
      nextPage?: number | null;
    }>;
  };
  intelligence?: {
    outcomeService?: RecoveryOutcomeService;
    schedulingService?: SchedulingService;
    operatorIntelligenceService?: OperatorIntelligenceService;
    collectorService?: TmsOutcomeCollectorService;
    runManualOutcomeSync?: (brandIds: string[] | null) => Promise<unknown>;
    historicalImporter?: HistoricalOutcomeImporter;
    resolveShipmentByAwbAndBrand?: (
      awb: string,
      brandCode: string
    ) => Promise<{ id: string; brandId: string; latestNdrEventId?: string } | null>;
    mlClient?: MlClient;
  };
}

interface AuthenticatedOpsRequest extends RequestWithId {
  opsAuth?: OpsSessionPayload;
}

const loginSchema = z.object({
  operatorId: z.string().trim().min(2).max(64),
  displayName: z.string().trim().min(2).max(80).optional(),
  accessCode: z.string().min(1).max(128).optional(),
});

const paginationQuerySchema = z.object({
  brandId: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

const shipmentsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  reasonCode: z.nativeEnum(NdrReasonCode).optional(),
  shipmentStatus: z.nativeEnum(ShipmentStatus).optional(),
  conversationStatus: z.nativeEnum(ConversationStatus).optional(),
  dateFrom: z.iso.datetime({ offset: true }).optional(),
  dateTo: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["updatedAt", "createdAt", "awb"]).default("updatedAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const conversationsQuerySchema = paginationQuerySchema.extend({
  status: z.nativeEnum(ConversationStatus).optional(),
  search: z.string().trim().max(100).optional(),
});

const takeoversQuerySchema = paginationQuerySchema.extend({
  status: z.nativeEnum(HumanTakeoverStatus).optional(),
});

const timelineQuerySchema = paginationQuerySchema.extend({
  eventType: z.string().trim().min(1).max(64).optional(),
});

const dateOrIsoSchema = z
  .string()
  .trim()
  .refine(
    (val) => /^\d{4}-\d{2}-\d{2}$/.test(val) || !Number.isNaN(Date.parse(val)),
    "Invalid date format; expected YYYY-MM-DD (IST) or ISO datetime."
  );

const analyticsQuerySchema = z.object({
  brandId: z.string().trim().min(1).optional(),
  dateFrom: dateOrIsoSchema.optional(),
  dateTo: dateOrIsoSchema.optional(),
  reasonCode: z.nativeEnum(NdrReasonCode).optional(),
  shipmentStatus: z.nativeEnum(ShipmentStatus).optional(),
  conversationStatus: z.nativeEnum(ConversationStatus).optional(),
  operationStatus: z.nativeEnum(OperationStatus).optional(),
});

const updateBrandConfigBodySchema = z
  .object({
    expectedVersion: z.number().int().min(0).optional(),
    communicationTone: z.string().trim().min(2).max(64),
    supportedLanguages: z.array(z.nativeEnum(LanguageCode)).min(1).max(4),
    allowedActions: z.array(z.nativeEnum(ShipmentOperationType)).min(1).max(5),
    maxReminders: z.number().int().min(0).max(1),
  })
  .strict();

function parseIstDateBoundary(value: string, boundary: "start" | "end"): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const suffix = boundary === "start" ? "T00:00:00.000+05:30" : "T23:59:59.999+05:30";
    return new Date(`${value}${suffix}`);
  }
  return new Date(value);
}

const assignTakeoverBodySchema = z.object({
  operatorRef: z.string().trim().min(1).max(128).optional(),
});

const resolveTakeoverBodySchema = z.object({
  resolutionNotes: z.string().trim().max(1000).optional(),
  close: z.boolean().optional(),
});

function extractBearerToken(req: Request): string | null {
  const auth = req.header("authorization");
  if (!auth || !auth.startsWith("Bearer ")) {
    return null;
  }
  const token = auth.slice("Bearer ".length).trim();
  return token || null;
}

export function createOpsRouter(deps: OpsRoutesDeps): Router {
  const router = Router();
  const limitPerMin = deps.rateLimitPerMinute ?? 60;
  const buckets = new Map<string, number[]>();

  function enforceRateLimit(req: Request, keySuffix: string): void {
    const now = Date.now();
    const key = `${req.ip || "unknown"}:${keySuffix}`;
    const windowStart = now - 60_000;
    const recent = (buckets.get(key) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= limitPerMin) {
      throw new AppError("Too many operations requests. Please slow down.", 429, "RATE_LIMITED");
    }
    recent.push(now);
    buckets.set(key, recent);
  }

  function requireOpsService(): OpsService {
    if (!deps.opsService) {
      throw new AppError(
        "Operations Console service is unavailable because the database repository is not connected.",
        503,
        "OPS_SERVICE_UNAVAILABLE"
      );
    }
    return deps.opsService;
  }

  function requireOpsAuth(req: AuthenticatedOpsRequest, _res: Response, next: NextFunction): void {
    try {
      const isProd = deps.nodeEnv === "production";
      if (!deps.opsAuthSecret) {
        throw new AppError(
          "Operations authentication is disabled because OPS_AUTH_SECRET is not configured.",
          503,
          "OPS_AUTH_UNCONFIGURED"
        );
      }

      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError("Operations authentication required.", 401, "UNAUTHORIZED");
      }

      const verified = verifyOpsSessionToken(token, deps.opsAuthSecret);
      if (isProd && verified.isDevSession) {
        throw new AppError(
          "Development operations sessions are not permitted in production.",
          403,
          "DEV_SESSION_FORBIDDEN"
        );
      }

      // If a trusted server-side operator directory is configured, re-bind brand scope
      // from the server directory so revoked operators or narrowed scopes take effect immediately.
      if (deps.operatorDirectory) {
        const record = deps.operatorDirectory.find((op) => op.operatorId === verified.operatorId);
        if (!record) {
          throw new AppError("Operator identity is not authorized.", 403, "OPERATOR_NOT_AUTHORIZED");
        }
        req.opsAuth = {
          ...verified,
          displayName: record.displayName,
          allowedBrandIds: [...record.allowedBrandIds],
        };
      } else {
        req.opsAuth = verified;
      }

      next();
    } catch (err) {
      next(err);
    }
  }

  /**
   * Operator login.
   * - In production, requires both OPS_AUTH_SECRET and a non-dev OPS_ACCESS_CODE (never uses a dev fallback).
   * - Issues non-dev session tokens (isDevSession: false) in production; dev session tokens remain rejected in production.
   */
  router.post("/auth/login", (req: RequestWithId, res: Response, next: NextFunction) => {
    try {
      enforceRateLimit(req, "ops_login");
      const isProd = deps.nodeEnv === "production";

      if (!deps.opsAuthSecret) {
        throw new AppError(
          "Operations authentication is disabled because OPS_AUTH_SECRET is not configured.",
          503,
          "OPS_AUTH_UNCONFIGURED"
        );
      }

      if (isProd) {
        const configuredCode = deps.opsAccessCode?.trim();
        if (
          !configuredCode ||
          configuredCode.length < 8 ||
          configuredCode === "12341234" ||
          /^replace-with/i.test(configuredCode)
        ) {
          throw new AppError(
            "Operations authentication is unavailable because a production OPS_ACCESS_CODE is not configured.",
            503,
            "OPS_AUTH_UNCONFIGURED"
          );
        }
      }

      if (req.body && typeof req.body === "object" && "allowedBrandIds" in req.body) {
        throw new AppError(
          "Client-supplied brand scopes are not permitted.",
          400,
          "CLIENT_BRAND_SCOPE_FORBIDDEN"
        );
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError("Invalid operator login payload.", 400, "VALIDATION_ERROR");
      }

      let resolvedOperatorId = parsed.data.operatorId;
      let resolvedDisplayName = parsed.data.displayName ?? parsed.data.operatorId;
      let resolvedBrandIds: string[] = ["*"];

      if (deps.operatorDirectory) {
        const record = deps.operatorDirectory.find(
          (op) => op.operatorId === parsed.data.operatorId
        );
        if (!record) {
          throw new AppError("Invalid operator credentials.", 401, "INVALID_CREDENTIALS");
        }
        const expectedCode = record.devAccessCode ?? deps.opsAccessCode;
        if (expectedCode) {
          if (
            !parsed.data.accessCode ||
            !verifyAccessCodeConstantTime(parsed.data.accessCode, expectedCode)
          ) {
            throw new AppError("Invalid operator credentials.", 401, "INVALID_CREDENTIALS");
          }
        }
        resolvedOperatorId = record.operatorId;
        resolvedDisplayName = record.displayName;
        resolvedBrandIds = [...record.allowedBrandIds];
      } else if (deps.opsAccessCode) {
        if (
          !parsed.data.accessCode ||
          !verifyAccessCodeConstantTime(parsed.data.accessCode, deps.opsAccessCode)
        ) {
          throw new AppError("Invalid operator access code.", 401, "INVALID_CREDENTIALS");
        }
      }

      const isDevSession = !isProd;
      const token = issueOpsSessionToken(
        {
          operatorId: resolvedOperatorId,
          displayName: resolvedDisplayName,
          allowedBrandIds: resolvedBrandIds,
          isDevSession,
          ttlSeconds: deps.opsSessionTtlSeconds ?? 28_800,
        },
        deps.opsAuthSecret
      );

      sendSuccess(
        res,
        {
          token,
          operator: {
            operatorId: resolvedOperatorId,
            displayName: resolvedDisplayName,
            allowedBrandIds: resolvedBrandIds,
            isDevSession,
          },
        },
        200,
        req.requestId
      );
    } catch (err) {
      next(err);
    }
  });

  router.get("/auth/me", requireOpsAuth, (req: AuthenticatedOpsRequest, res: Response) => {
    const auth = req.opsAuth!;
    sendSuccess(
      res,
      {
        operatorId: auth.operatorId,
        displayName: auth.displayName,
        allowedBrandIds: auth.allowedBrandIds,
        isDevSession: auth.isDevSession,
      },
      200,
      req.requestId
    );
  });

  router.get("/brands", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
      const brands = await service.listBrands(brandIds);
      sendSuccess(res, { brands }, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get("/overview", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const requestedBrand =
        typeof req.query.brandId === "string" ? req.query.brandId : undefined;
      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        requestedBrand
      );
      const metrics = await service.getOverview(brandIds);
      sendSuccess(res, { metrics }, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get("/shipments", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const parsed = shipmentsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid shipment filter parameters.", 400, "VALIDATION_ERROR");
      }

      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        parsed.data.brandId
      );
      const result = await service.listShipments({
        brandIds,
        search: parsed.data.search || undefined,
        reasonCode: parsed.data.reasonCode,
        shipmentStatus: parsed.data.shipmentStatus,
        conversationStatus: parsed.data.conversationStatus,
        dateFrom: parsed.data.dateFrom ? new Date(parsed.data.dateFrom) : undefined,
        dateTo: parsed.data.dateTo ? new Date(parsed.data.dateTo) : undefined,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        sortBy: parsed.data.sortBy,
        sortOrder: parsed.data.sortOrder,
      });
      sendSuccess(res, result, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/shipments/:shipmentId",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const shipmentId = String(req.params.shipmentId ?? "").trim();
        if (!z.string().uuid().safeParse(shipmentId).success) {
          throw new AppError("Shipment not found.", 404, "NOT_FOUND");
        }
        const service = requireOpsService();
        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const shipment = await service.getShipmentDetail(brandIds, shipmentId);
        sendSuccess(res, { shipment }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/shipments/:shipmentId/timeline",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const shipmentId = String(req.params.shipmentId ?? "").trim();
        if (!z.string().uuid().safeParse(shipmentId).success) {
          throw new AppError("Shipment not found.", 404, "NOT_FOUND");
        }
        const service = requireOpsService();
        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const timeline = await service.getShipmentTimeline(brandIds, shipmentId);
        sendSuccess(res, { timeline }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/conversations", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const parsed = conversationsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid conversation filter parameters.", 400, "VALIDATION_ERROR");
      }

      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        parsed.data.brandId
      );
      const result = await service.listConversations({
        brandIds,
        status: parsed.data.status,
        search: parsed.data.search || undefined,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });
      sendSuccess(res, result, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/conversations/:conversationId",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const service = requireOpsService();
        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const conversation = await service.getConversationDetail(
          brandIds,
          String(req.params.conversationId)
        );
        sendSuccess(res, { conversation }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/takeovers", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const parsed = takeoversQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid takeover filter parameters.", 400, "VALIDATION_ERROR");
      }

      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        parsed.data.brandId
      );
      const result = await service.listTakeovers({
        brandIds,
        status: parsed.data.status,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });
      sendSuccess(res, result, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/takeovers/:takeoverId/assign",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        enforceRateLimit(req, `takeover_assign:${req.opsAuth!.operatorId}`);
        const service = requireOpsService();
        const parsed = assignTakeoverBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError("Invalid takeover assignment payload.", 400, "VALIDATION_ERROR");
        }

        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const updated = await service.assignTakeover({
          brandIds,
          takeoverId: String(req.params.takeoverId),
          operatorRef: parsed.data.operatorRef ?? req.opsAuth!.operatorId,
        });
        sendSuccess(res, { takeover: updated }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/takeovers/:takeoverId/resolve",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        enforceRateLimit(req, `takeover_resolve:${req.opsAuth!.operatorId}`);
        const service = requireOpsService();
        const parsed = resolveTakeoverBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError("Invalid takeover resolution payload.", 400, "VALIDATION_ERROR");
        }

        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const updated = await service.resolveTakeover({
          brandIds,
          takeoverId: String(req.params.takeoverId),
          resolutionNotes: parsed.data.resolutionNotes,
          close: parsed.data.close,
        });
        sendSuccess(res, { takeover: updated }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/conversations/:conversationId/resume",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        enforceRateLimit(req, `conv_resume:${req.opsAuth!.operatorId}`);
        const service = requireOpsService();
        const brandIds = resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds);
        const result = await service.resumeAutomation({
          brandIds,
          conversationId: String(req.params.conversationId),
          actorId: req.opsAuth!.operatorId,
        });
        sendSuccess(res, result, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/timeline", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const parsed = timelineQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid timeline filter parameters.", 400, "VALIDATION_ERROR");
      }

      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        parsed.data.brandId
      );
      const result = await service.listGlobalTimeline({
        brandIds,
        eventType: parsed.data.eventType,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });
      sendSuccess(res, result, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get("/analytics", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const parsed = analyticsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid analytics filter parameters.", 400, "VALIDATION_ERROR");
      }

      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        parsed.data.brandId
      );
      const dateFrom = parsed.data.dateFrom
        ? parseIstDateBoundary(parsed.data.dateFrom, "start")
        : undefined;
      const dateTo = parsed.data.dateTo
        ? parseIstDateBoundary(parsed.data.dateTo, "end")
        : undefined;

      if (dateFrom && dateTo && dateFrom > dateTo) {
        throw new AppError("dateFrom cannot be after dateTo.", 400, "VALIDATION_ERROR");
      }

      const analytics = await service.getAnalytics({
        brandIds,
        dateFrom,
        dateTo,
        reasonCode: parsed.data.reasonCode,
        shipmentStatus: parsed.data.shipmentStatus,
        conversationStatus: parsed.data.conversationStatus,
        operationStatus: parsed.data.operationStatus,
      });

      sendSuccess(res, { analytics }, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get("/brand-configs", requireOpsAuth, async (req: AuthenticatedOpsRequest, res, next) => {
    try {
      const service = requireOpsService();
      const requestedBrand =
        typeof req.query.brandId === "string" ? req.query.brandId : undefined;
      const brandIds = resolveAuthorizedBrandScope(
        req.opsAuth!.allowedBrandIds,
        requestedBrand
      );
      const configs = await service.listBrandConfigs(brandIds);
      sendSuccess(res, { configs }, 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/brand-configs/:brandId",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const service = requireOpsService();
        const brandIds = resolveAuthorizedBrandScope(
          req.opsAuth!.allowedBrandIds,
          String(req.params.brandId)
        );
        const detail = await service.getBrandConfigDetail(
          brandIds,
          String(req.params.brandId)
        );
        sendSuccess(res, { detail }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.put(
    "/brand-configs/:brandId",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        enforceRateLimit(req, `brand_config:${req.opsAuth!.operatorId}`);
        const service = requireOpsService();
        const targetBrandId = String(req.params.brandId);
        const brandIds = resolveAuthorizedBrandScope(
          req.opsAuth!.allowedBrandIds,
          targetBrandId
        );

        const parsed = updateBrandConfigBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            parsed.error.issues[0]?.message ?? "Invalid brand configuration payload.",
            400,
            "VALIDATION_ERROR"
          );
        }

        const detail = await service.updateBrandConfig(brandIds, {
          brandId: targetBrandId,
          operatorId: req.opsAuth!.operatorId,
          expectedVersion: parsed.data.expectedVersion,
          communicationTone: parsed.data.communicationTone,
          supportedLanguages: parsed.data.supportedLanguages,
          allowedActions: parsed.data.allowedActions,
          maxReminders: parsed.data.maxReminders,
        });

        sendSuccess(res, { detail }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  if (deps.evalDeps) {
    const evalHandlers = createEvalHandlers(deps.evalDeps);
    router.post(
      "/eval/runs",
      requireOpsAuth,
      (req: AuthenticatedOpsRequest, res, next) => {
        enforceRateLimit(req, `eval_run:${req.opsAuth!.operatorId}`);
        void evalHandlers.triggerRun(req, res, next);
      }
    );
    router.get("/eval/runs", requireOpsAuth, (req, res, next) => {
      void evalHandlers.listRuns(req, res, next);
    });
    router.get("/eval/runs/:runId", requireOpsAuth, (req, res, next) => {
      void evalHandlers.getRun(req, res, next);
    });
  }

  const intelligenceOverviewQuerySchema = paginationQuerySchema.extend({
    dateFrom: z.iso.datetime({ offset: true }).optional(),
    dateTo: z.iso.datetime({ offset: true }).optional(),
    reasonCode: z.nativeEnum(NdrReasonCode).optional(),
    workflowStatus: z.nativeEnum(ConversationStatus).optional(),
    actionType: z.nativeEnum(RecoveryActionCode).optional(),
    verificationStatus: z.nativeEnum(OutcomeVerificationStatus).optional(),
  });

  router.get(
    "/intelligence/overview",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const parsed = intelligenceOverviewQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new AppError(
            parsed.error.issues[0]?.message ?? "Invalid intelligence query parameters.",
            400,
            "VALIDATION_ERROR"
          );
        }
        const brandIds = resolveAuthorizedBrandScope(
          req.opsAuth!.allowedBrandIds,
          parsed.data.brandId
        );
        if (!deps.intelligence?.operatorIntelligenceService) {
          throw new AppError(
            "Operator intelligence service is not configured.",
            503,
            "INTELLIGENCE_UNAVAILABLE"
          );
        }
        const overview = await deps.intelligence.operatorIntelligenceService.getIntelligenceOverview(
          {
            brandIds,
            dateFrom: parsed.data.dateFrom ? new Date(parsed.data.dateFrom) : undefined,
            dateTo: parsed.data.dateTo ? new Date(parsed.data.dateTo) : undefined,
            reasonCode: parsed.data.reasonCode,
            workflowStatus: parsed.data.workflowStatus,
            actionType: parsed.data.actionType,
            verificationStatus: parsed.data.verificationStatus,
            page: parsed.data.page,
            pageSize: parsed.data.pageSize,
          }
        );
        sendSuccess(res, { overview }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/intelligence/diagnostics",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        const mlDiagnostics = deps.intelligence?.mlClient
          ? await deps.intelligence.mlClient.getReadinessDiagnostics(req.requestId)
          : null;
        sendSuccess(
          res,
          {
            mlServiceReachable: mlDiagnostics !== null,
            shadowModeEnforced: true,
            diagnostics: mlDiagnostics ?? {
              recovery_prediction: { readiness_status: "NOT_READY" },
              decision_bandit: { readiness_status: "NOT_READY", shadow_mode_enforced: true },
              intelligent_scheduling: {
                ranking_mode: "DETERMINISTIC_PREFERENCE_ONLY",
                model_readiness: "NOT_READY",
              },
            },
          },
          200,
          req.requestId
        );
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/intelligence/research",
    requireOpsAuth,
    (_req: AuthenticatedOpsRequest, res: Response, next: NextFunction) => {
      try {
        const readJson = (filePath: string): unknown => {
          if (!existsSync(filePath)) return null;
          try {
            return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
          } catch {
            return null;
          }
        };
        const researchDir = [
          path.resolve(process.cwd(), "ml/artifacts/research"),
          path.resolve(process.cwd(), "../../ml/artifacts/research"),
        ].find((dir) => existsSync(dir));
        const mlArtifactsRoot = researchDir ? path.dirname(researchDir) : null;
        const simMeta = mlArtifactsRoot
          ? readJson(path.join(mlArtifactsRoot, "recovery", "sim_metadata.json"))
          : null;
        const simModelLoaded = Boolean(
          mlArtifactsRoot && existsSync(path.join(mlArtifactsRoot, "recovery", "sim_model.joblib"))
        );
        const banditRaw = mlArtifactsRoot
          ? (readJson(path.join(mlArtifactsRoot, "decision", "linucb_sim_state.json")) as {
              sample_count?: number;
              cumulative_reward?: number;
              action_counts?: Record<string, number>;
              decision_history?: unknown[];
              model_version?: string;
            } | null)
          : null;
        sendSuccess(
          res,
          {
            research: {
              ladeResearch: researchDir
                ? readJson(path.join(researchDir, "lade_research_latest.json"))
                : null,
              recoveryExperiment: researchDir
                ? readJson(path.join(researchDir, "recovery_experiment_latest.json"))
                : null,
              linucbExperiment: researchDir
                ? readJson(path.join(researchDir, "linucb_experiment_latest.json"))
                : null,
              recoverySimulation: {
                artifactLoaded: simModelLoaded,
                metadata: simMeta,
              },
              banditSimulation: banditRaw
                ? {
                    modelVersion: banditRaw.model_version ?? "linucb-sim-v2",
                    sampleCount: banditRaw.sample_count ?? 0,
                    cumulativeReward: banditRaw.cumulative_reward ?? 0,
                    averageReward:
                      banditRaw.sample_count && banditRaw.sample_count > 0
                        ? Number(
                            ((banditRaw.cumulative_reward ?? 0) / banditRaw.sample_count).toFixed(4)
                          )
                        : 0,
                    actionCounts: banditRaw.action_counts ?? {},
                    recentHistory: Array.isArray(banditRaw.decision_history)
                      ? [...banditRaw.decision_history].slice(-10).reverse()
                      : [],
                  }
                : null,
            },
          },
          200,
          _req.requestId
        );
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/intelligence/recovery/predict",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        if (!deps.intelligence?.mlClient || !deps.intelligence.mlClient.isConfigured()) {
          throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const prediction = await deps.intelligence.mlClient.predictSimulatedRecovery(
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
        if (!prediction) {
          throw new AppError("ML inference service unavailable.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        sendSuccess(res, { prediction }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/intelligence/bandit/state",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        if (!deps.intelligence?.mlClient || !deps.intelligence.mlClient.isConfigured()) {
          throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        const state = await deps.intelligence.mlClient.getBanditSimulationState(req.requestId);
        if (!state) {
          throw new AppError("ML bandit service unavailable.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        sendSuccess(res, { bandit: state }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/intelligence/bandit/step",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        if (!deps.intelligence?.mlClient || !deps.intelligence.mlClient.isConfigured()) {
          throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const step = await deps.intelligence.mlClient.stepBanditSimulation(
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
        if (!step) {
          throw new AppError("ML bandit service unavailable.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        sendSuccess(res, { step }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/intelligence/bandit/batch",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        if (!deps.intelligence?.mlClient || !deps.intelligence.mlClient.isConfigured()) {
          throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const batch = await deps.intelligence.mlClient.batchBanditSimulation(
          {
            nSteps: typeof body.nSteps === "number" ? body.nSteps : 25,
            seed: typeof body.seed === "number" ? body.seed : 42,
          },
          req.requestId
        );
        if (!batch) {
          throw new AppError("ML bandit service unavailable.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        sendSuccess(res, { batch }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/intelligence/simulation/run",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res, next) => {
      try {
        if (!deps.intelligence?.mlClient || !deps.intelligence.mlClient.isConfigured()) {
          throw new AppError("Python ML service URL is not configured.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const simulation = await deps.intelligence.mlClient.runEndToEndSimulation(
          {
            nScenarios: typeof body.nScenarios === "number" ? body.nScenarios : 11,
            seed: typeof body.seed === "number" ? body.seed : 42,
          },
          req.requestId
        );
        if (!simulation) {
          throw new AppError("ML simulation service unavailable.", 503, "ML_SERVICE_UNAVAILABLE");
        }
        sendSuccess(res, { simulation }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  if (deps.intelligence?.schedulingService) {
    const schedulingSvc = deps.intelligence.schedulingService;
    router.post(
      "/intelligence/schedule/recommend",
      requireOpsAuth,
      async (req: AuthenticatedOpsRequest, res, next) => {
        try {
          const brandId = String(req.body?.brandId ?? "");
          resolveAuthorizedBrandScope(req.opsAuth!.allowedBrandIds, brandId);
          const pincode = String(req.body?.pincode ?? "");
          if (!/^\d{6}$/.test(pincode)) {
            throw new AppError("Valid 6-digit pincode is required.", 400, "VALIDATION_ERROR");
          }
          const recommendation = await schedulingSvc.recommendSchedule(
            {
              brandId,
              pincode,
              pincodeServiceable:
                typeof req.body?.pincodeServiceable === "boolean"
                  ? req.body.pincodeServiceable
                  : undefined,
              referenceDateIst: req.body?.referenceDateIst,
              preferredDateIst: req.body?.preferredDateIst,
              preferredSlot: req.body?.preferredSlot,
              holidaysIst: Array.isArray(req.body?.holidaysIst) ? req.body.holidaysIst : undefined,
            },
            req.requestId
          );
          sendSuccess(res, { recommendation }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );
  }

  if (deps.intelligence?.runManualOutcomeSync) {
    const runSync = deps.intelligence.runManualOutcomeSync;
    router.post(
      "/intelligence/outcomes/sync",
      requireOpsAuth,
      async (req: AuthenticatedOpsRequest, res, next) => {
        try {
          enforceRateLimit(req, `outcome_sync:${req.opsAuth!.operatorId}`);
          const targetBrandId =
            typeof req.body?.brandId === "string" && req.body.brandId.trim()
              ? req.body.brandId.trim()
              : undefined;
          const brandIds = resolveAuthorizedBrandScope(
            req.opsAuth!.allowedBrandIds,
            targetBrandId
          );
          const summary = await runSync(brandIds);
          sendSuccess(res, { summary }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );
  }

  if (
    deps.intelligence?.historicalImporter &&
    deps.intelligence?.resolveShipmentByAwbAndBrand
  ) {
    const importer = deps.intelligence.historicalImporter;
    const resolver = deps.intelligence.resolveShipmentByAwbAndBrand;
    router.post(
      "/intelligence/outcomes/import",
      requireOpsAuth,
      async (req: AuthenticatedOpsRequest, res, next) => {
        try {
          enforceRateLimit(req, `outcome_import:${req.opsAuth!.operatorId}`);
          const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
          if (!rows || rows.length === 0 || rows.length > 500) {
            throw new AppError(
              "rows array (1-500 items) is required.",
              400,
              "VALIDATION_ERROR"
            );
          }
          const brandIds = resolveAuthorizedBrandScope(
            req.opsAuth!.allowedBrandIds,
            undefined
          );
          const dryRun = Boolean(req.body?.dryRun);
          const summary = await importer.importRows(rows, resolver, brandIds, { dryRun });
          sendSuccess(res, { summary }, 200, req.requestId);
        } catch (err) {
          next(err);
        }
      }
    );
  }

  const ndrSyncBodySchema = z.object({
    status: z.enum(["open", "closed"]).optional(),
    startPage: z.number().int().min(1).max(500).optional(),
    maxPages: z.number().int().min(1).max(10).optional(),
    perPage: z.number().int().min(1).max(50).optional(),
  });

  router.get(
    "/ndr/sync/status",
    requireOpsAuth,
    (req: AuthenticatedOpsRequest, res: Response, next: NextFunction) => {
      try {
        const syncStatus: NdrSyncStateSummary = deps.ndrSync
          ? deps.ndrSync.getStatus()
          : {
              state: "IDLE",
              tmsConfigured: false,
              lastSuccessfulSyncAt: null,
              lastAttemptedSyncAt: null,
              pagesFetched: 0,
              recordsFetched: 0,
              recordsCreated: 0,
              recordsUpdated: 0,
              recordsUnchanged: 0,
              duplicatesSkipped: 0,
              failedRecords: 0,
              lastError: null,
            };
        sendSuccess(res, { syncStatus }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/ndr/sync",
    requireOpsAuth,
    async (req: AuthenticatedOpsRequest, res: Response, next: NextFunction) => {
      try {
        if (!req.opsAuth!.allowedBrandIds.includes("*")) {
          throw new AppError(
            "Manual TMS NDR sync requires global operator brand scope.",
            403,
            "FORBIDDEN"
          );
        }
        if (!deps.ndrSync || !deps.ndrSync.getStatus().tmsConfigured) {
          throw new AppError(
            "TMS NDR sync is unavailable because TMS_API_KEY, TMS_BASE_URL, or database persistence is not configured.",
            503,
            "TMS_NOT_CONFIGURED"
          );
        }
        const parsed = ndrSyncBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError(
            parsed.error.issues[0]?.message ?? "Invalid NDR sync request",
            400,
            "VALIDATION_ERROR"
          );
        }

        const outcome = await deps.ndrSync.sync({
          statusFilter: parsed.data.status,
          startPage: parsed.data.startPage,
          maxPages: parsed.data.maxPages,
          perPage: parsed.data.perPage,
          correlationId: req.requestId,
        });
        sendSuccess(res, outcome, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
