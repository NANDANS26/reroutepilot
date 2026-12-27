import { createHash } from "node:crypto";
import { ConversationChannel, type LanguageCode } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { logger } from "../../config/logger";
import type { RequestWithId } from "../../middleware/requestLogger";
import { AppError } from "../../shared/appError";
import { TmsAuthenticationError, TmsError, type TmsTenantCredentials } from "../tms";
import type { NdrRescueWorkflowEngine } from "../workflow";

export interface ResolvedEvalNdrContext {
  brandId: string;
  shipmentId: string;
  ndrEventId: string;
  tenantKeyId: string;
  preferredLanguage?: LanguageCode | null;
}

export interface EvalConversationRoutesDeps {
  enabled: boolean;
  workflowEngine: NdrRescueWorkflowEngine;
  resolveOrSyncNdrByAwb: (input: {
    awb: string;
    tmsApiKey: string;
    tenantKeyId: string;
  }) => Promise<ResolvedEvalNdrContext | null>;
  fallbackTmsCredentials?: TmsTenantCredentials;
}

const createEvalConversationSchema = z
  .object({
    awb: z.string().trim().min(1, "awb is required.").max(64),
    tms_api_key: z.string().trim().min(1, "tms_api_key is required.").max(256),
  })
  .strict();

const sendEvalMessageSchema = z
  .object({
    text: z.string().trim().min(1, "text is required.").max(4000),
  })
  .strict();

const conversationIdParamSchema = z.string().trim().min(1).max(128);

export function deriveEvalTenantKeyId(tmsApiKey: string): string {
  return `eval_${createHash("sha256").update(tmsApiKey).digest("hex").slice(0, 16)}`;
}

/**
 * Express router implementing the assignment's automated evaluation endpoints:
 * - POST /api/eval/conversations
 * - POST /api/eval/conversations/:id/messages
 *
 * Reuses the production NdrRescueWorkflowEngine, PolicyService, AgentOrchestrator,
 * and idempotent TMS write-back without duplicating business logic.
 */
export function createEvalConversationRouter(deps: EvalConversationRoutesDeps): Router {
  const router = Router();

  // In-memory credential cache bound to conversationId so subsequent message turns
  // use the exact tms_api_key supplied when the evaluation conversation started.
  const conversationCredentials = new Map<string, TmsTenantCredentials>();

  // Per-conversation promise chain to serialize concurrent message submissions safely.
  const conversationLocks = new Map<string, Promise<void>>();

  async function withConversationLock<T>(
    conversationId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const previous = conversationLocks.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    conversationLocks.set(conversationId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (conversationLocks.get(conversationId) === chained) {
        conversationLocks.delete(conversationId);
      }
    }
  }

  function ensureEnabled(req: Request, _res: Response, next: NextFunction): void {
    if (!deps.enabled) {
      next(
        new AppError(
          "Evaluation conversation endpoints are disabled.",
          404,
          "EVAL_ENDPOINTS_DISABLED"
        )
      );
      return;
    }
    void req;
    next();
  }

  router.use(ensureEnabled);

  router.post("/conversations", async (req: RequestWithId, res: Response, next: NextFunction) => {
    try {
      const parsed = createEvalConversationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          "Invalid evaluation conversation request.",
          400,
          "VALIDATION_ERROR"
        );
      }

      const { awb, tms_api_key: tmsApiKey } = parsed.data;
      const tenantKeyId = deriveEvalTenantKeyId(tmsApiKey);

      let ndrContext: ResolvedEvalNdrContext | null;
      try {
        ndrContext = await deps.resolveOrSyncNdrByAwb({
          awb,
          tmsApiKey,
          tenantKeyId,
        });
      } catch (error) {
        if (error instanceof TmsAuthenticationError) {
          throw new AppError(
            "Invalid or unauthorized TMS API key.",
            401,
            "TMS_UNAUTHORIZED"
          );
        }
        if (error instanceof TmsError) {
          throw new AppError(
            `Failed to fetch AWB ${awb} from TMS.`,
            error.statusCode && error.statusCode >= 400 && error.statusCode < 500
              ? error.statusCode
              : 502,
            error.code
          );
        }
        throw error;
      }

      if (!ndrContext) {
        throw new AppError(
          `No NDR record found for AWB ${awb}.`,
          404,
          "NDR_NOT_FOUND"
        );
      }

      const startResult = await deps.workflowEngine.startConversation({
        brandId: ndrContext.brandId,
        shipmentId: ndrContext.shipmentId,
        ndrEventId: ndrContext.ndrEventId,
        channel: ConversationChannel.WHATSAPP,
        preferredLanguage: ndrContext.preferredLanguage ?? null,
      });

      if (!startResult.conversationId || startResult.suppressed) {
        throw new AppError(
          "Customer is opted out or suppressed from automated outreach.",
          409,
          "CUSTOMER_SUPPRESSED"
        );
      }

      conversationCredentials.set(startResult.conversationId, {
        tenantKeyId: ndrContext.tenantKeyId,
        apiKey: tmsApiKey,
      });

      logger.info(
        {
          correlationId: req.requestId,
          conversationId: startResult.conversationId,
          awb,
          brandId: ndrContext.brandId,
        },
        "eval_conversation_started"
      );

      res.status(201).json({
        conversation_id: startResult.conversationId,
        messages: startResult.responseText ? [{ text: startResult.responseText }] : [],
      });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/conversations/:id/messages",
    async (req: RequestWithId, res: Response, next: NextFunction) => {
      try {
        const parsedId = conversationIdParamSchema.safeParse(req.params.id);
        if (!parsedId.success) {
          throw new AppError("Invalid conversation ID.", 400, "VALIDATION_ERROR");
        }

        const parsedBody = sendEvalMessageSchema.safeParse(req.body);
        if (!parsedBody.success) {
          throw new AppError(
            "Invalid evaluation message payload.",
            400,
            "VALIDATION_ERROR"
          );
        }

        const conversationId = parsedId.data;
        const text = parsedBody.data.text;

        const turnResult = await withConversationLock(conversationId, async () => {
          const credentials =
            conversationCredentials.get(conversationId) ?? deps.fallbackTmsCredentials;

          if (!credentials) {
            throw new AppError(
              "Conversation not found or missing TMS credentials.",
              404,
              "CONVERSATION_NOT_FOUND"
            );
          }

          try {
            return await deps.workflowEngine.handleCustomerMessage({
              conversationId,
              customerMessage: text,
              credentials,
              correlationId: req.requestId,
            });
          } catch (error) {
            if (
              error instanceof Error &&
              /^Conversation .+ not found\.$/i.test(error.message)
            ) {
              throw new AppError(
                `Conversation ${conversationId} not found.`,
                404,
                "CONVERSATION_NOT_FOUND"
              );
            }
            throw error;
          }
        });

        logger.info(
          {
            correlationId: req.requestId,
            conversationId,
            workflowState: turnResult.workflowState,
            operationType: turnResult.operationType,
            operationStatus: turnResult.operationStatus,
          },
          "eval_conversation_message_processed"
        );

        res.status(200).json({
          messages: turnResult.responseText ? [{ text: turnResult.responseText }] : [],
        });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
