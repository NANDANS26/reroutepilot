import { z } from "zod";
import type { RequestWithId } from "../../middleware/requestLogger";
import { sendSuccess } from "../../shared/apiResponse";
import { AppError } from "../../shared/appError";
import type { EvalRepository } from "./eval.repository";
import { runEvaluationHarness } from "./eval.runner";

export interface EvalRoutesDeps {
  repository: EvalRepository;
  datasetPath?: string;
  geminiApiKey?: string;
  geminiModel?: string;
}

const triggerEvalSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    useLiveGemini: z.boolean().optional(),
    limit: z.number().int().min(1).max(300).optional(),
  })
  .strict();

export function createEvalHandlers(deps: EvalRoutesDeps) {
  return {
    triggerRun: async (
      req: RequestWithId & { opsAuth?: { operatorId: string; allowedBrandIds: string[] } },
      res: import("express").Response,
      next: import("express").NextFunction
    ) => {
      try {
        if (!req.opsAuth?.allowedBrandIds.includes("*")) {
          throw new AppError(
            "Evaluation execution requires global operator scope.",
            403,
            "EVAL_FORBIDDEN"
          );
        }

        const parsed = triggerEvalSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError("Invalid evaluation run parameters.", 400, "VALIDATION_ERROR");
        }

        if (parsed.data.useLiveGemini && !deps.geminiApiKey) {
          throw new AppError(
            "Live Gemini evaluation requested, but GEMINI_API_KEY is not configured.",
            400,
            "GEMINI_KEY_MISSING"
          );
        }

        const summary = await runEvaluationHarness({
          datasetPath: deps.datasetPath,
          name: parsed.data.name ?? `Ops Eval (${req.opsAuth.operatorId})`,
          geminiApiKey: deps.geminiApiKey,
          geminiModel: deps.geminiModel,
          useLiveGemini: parsed.data.useLiveGemini,
          limit: parsed.data.limit,
        });

        await deps.repository.saveRun(summary);
        sendSuccess(res, { run: summary }, 201, req.requestId);
      } catch (err) {
        next(err);
      }
    },

    listRuns: async (
      req: RequestWithId & { opsAuth?: { allowedBrandIds: string[] } },
      res: import("express").Response,
      next: import("express").NextFunction
    ) => {
      try {
        if (!req.opsAuth?.allowedBrandIds.includes("*")) {
          throw new AppError(
            "Evaluation results require global operator scope.",
            403,
            "EVAL_FORBIDDEN"
          );
        }
        const runs = await deps.repository.listRuns(20);
        sendSuccess(res, { runs }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    },

    getRun: async (
      req: RequestWithId & { opsAuth?: { allowedBrandIds: string[] } },
      res: import("express").Response,
      next: import("express").NextFunction
    ) => {
      try {
        if (!req.opsAuth?.allowedBrandIds.includes("*")) {
          throw new AppError(
            "Evaluation results require global operator scope.",
            403,
            "EVAL_FORBIDDEN"
          );
        }
        const run = await deps.repository.getRunById(String(req.params.runId));
        if (!run) {
          throw new AppError("Evaluation run not found.", 404, "EVAL_RUN_NOT_FOUND");
        }
        sendSuccess(res, { run }, 200, req.requestId);
      } catch (err) {
        next(err);
      }
    },
  };
}
