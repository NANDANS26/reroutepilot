import { timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { RequestWithId } from "../../middleware/requestLogger";
import { sendSuccess } from "../../shared/apiResponse";
import { AppError } from "../../shared/appError";
import type { JobRepository } from "../jobs";
import type { HumanTakeoverService } from "./takeover.service";

export interface InternalRoutesDeps {
  takeoverService: HumanTakeoverService;
  jobRepository: JobRepository;
  internalApiToken?: string;
}

const requestTakeoverBodySchema = z.object({
  brandId: z.string().min(1),
  shipmentId: z.string().min(1),
  conversationId: z.string().min(1),
  reason: z.string().trim().min(1).max(500),
  operatorRef: z.string().trim().min(1).max(128).optional(),
});

const resolveTakeoverBodySchema = z.object({
  brandId: z.string().min(1),
  resolutionNotes: z.string().trim().max(1000).optional(),
  close: z.boolean().optional(),
});

const resumeAutomationBodySchema = z.object({
  brandId: z.string().min(1),
  actorId: z.string().trim().min(1).max(128),
});

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const supplied = authHeader.slice("Bearer ".length).trim();
  if (supplied.length !== expectedToken.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expectedToken));
}

export function createInternalOperationsRouter(deps: InternalRoutesDeps): Router {
  const router = Router();

  // Fail-closed internal authentication middleware
  router.use((req: Request, _res: Response, next: NextFunction) => {
    if (!deps.internalApiToken) {
      next(
        new AppError(
          "Internal operations API is disabled because INTERNAL_API_TOKEN is not configured.",
          503,
          "INTERNAL_API_DISABLED"
        )
      );
      return;
    }

    if (!verifyBearerToken(req.header("authorization"), deps.internalApiToken)) {
      next(new AppError("Unauthorized internal request.", 401, "UNAUTHORIZED"));
      return;
    }

    next();
  });

  router.post("/takeovers", async (req: RequestWithId, res: Response, next: NextFunction) => {
    try {
      const parsed = requestTakeoverBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError("Invalid takeover request payload.", 400, "VALIDATION_ERROR");
      }

      const result = await deps.takeoverService.requestTakeover(parsed.data);
      sendSuccess(res, result, result.created ? 201 : 200, req.requestId);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/takeovers/:conversationId",
    async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const brandId = typeof req.query.brandId === "string" ? req.query.brandId.trim() : "";
        if (!brandId) {
          throw new AppError("brandId query parameter is required.", 400, "VALIDATION_ERROR");
        }

        const state = await deps.takeoverService.getTakeoverState(
          brandId,
          String(req.params.conversationId)
        );
        sendSuccess(res, state, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/takeovers/:takeoverId/resolve",
    async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const parsed = resolveTakeoverBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError("Invalid takeover resolution payload.", 400, "VALIDATION_ERROR");
        }

        const updated = await deps.takeoverService.resolveTakeover({
          brandId: parsed.data.brandId,
          takeoverId: String(req.params.takeoverId),
          resolutionNotes: parsed.data.resolutionNotes,
          close: parsed.data.close,
        });
        sendSuccess(res, updated, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/conversations/:conversationId/resume",
    async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const parsed = resumeAutomationBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError("Invalid resume payload.", 400, "VALIDATION_ERROR");
        }

        const result = await deps.takeoverService.resumeAutomation({
          brandId: parsed.data.brandId,
          conversationId: String(req.params.conversationId),
          actorId: parsed.data.actorId,
        });
        sendSuccess(res, result, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/jobs/:conversationId",
    async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const brandId = typeof req.query.brandId === "string" ? req.query.brandId.trim() : "";
        if (!brandId) {
          throw new AppError("brandId query parameter is required.", 400, "VALIDATION_ERROR");
        }

        const jobs = await deps.jobRepository.findJobsByConversation(
          brandId,
          String(req.params.conversationId)
        );
        // Strip metadata to avoid leaking any internal details in diagnostics
        const sanitized = jobs.map((j) => ({
          id: j.id,
          conversationId: j.conversationId,
          jobType: j.jobType,
          status: j.status,
          scheduledFor: j.scheduledFor,
          attemptCount: j.attemptCount,
          maxAttempts: j.maxAttempts,
          lastErrorCode: j.lastErrorCode,
          executedAt: j.executedAt,
          cancellationReason: j.cancellationReason,
        }));
        sendSuccess(res, { jobs: sanitized }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
