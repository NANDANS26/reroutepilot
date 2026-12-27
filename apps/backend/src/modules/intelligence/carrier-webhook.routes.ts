import { createHmac, timingSafeEqual } from "node:crypto";
import {
  DataProvenance,
  OutcomeVerificationStatus,
  RecoveryOutcomeType,
} from "@prisma/client";
import { Router, type Request } from "express";
import { z } from "zod";
import { sendSuccess } from "../../shared/apiResponse";
import { AppError } from "../../shared/appError";
import type { DecisionShadowService } from "./decision-shadow.service";
import type { RecoveryOutcomeService } from "./recovery-outcome.service";

export interface CarrierWebhookDeps {
  webhookSecret?: string;
  authorizedSource?: string;
  maxSkewSeconds?: number;
  outcomeService: RecoveryOutcomeService;
  shadowService?: DecisionShadowService;
  resolveShipmentByAwbAndBrand: (
    awb: string,
    brandCode: string
  ) => Promise<{ id: string; brandId: string; latestNdrEventId?: string } | null>;
}

const carrierWebhookBodySchema = z.object({
  externalEventId: z.string().trim().min(3).max(128),
  awb: z.string().trim().min(3).max(64),
  brandCode: z.string().trim().min(1).max(64),
  eventType: z.enum(["shipment.delivered", "shipment.rto_completed"]),
  occurredAt: z.iso.datetime({ offset: true }),
  sourceSystem: z.string().trim().min(1).max(64),
  sourceShipmentRef: z.string().trim().max(128).optional(),
});

export function verifyHmacSignature(
  rawBody: Buffer,
  signatureHeader: string,
  secret: string
): boolean {
  const normalized = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;
  if (!/^[a-fA-F0-9]{64}$/.test(normalized)) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(normalized.toLowerCase(), "utf8");
  const b = Buffer.from(expected.toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function createCarrierWebhookRouter(deps: CarrierWebhookDeps): Router {
  const router = Router();
  const maxSkewMs = (deps.maxSkewSeconds ?? 300) * 1000;

  router.post("/carrier/outcomes", async (req: Request & { rawBody?: Buffer }, res, next) => {
    try {
      if (!deps.webhookSecret) {
        throw new AppError(
          "Carrier outcome webhook is not configured.",
          503,
          "WEBHOOK_DISABLED"
        );
      }

      const signature = req.header("x-webhook-signature") ?? "";
      const timestampHeader = req.header("x-webhook-timestamp") ?? "";
      if (!signature || !timestampHeader) {
        throw new AppError("Missing webhook signature or timestamp.", 401, "UNAUTHORIZED");
      }

      const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
      if (!verifyHmacSignature(rawBody, signature, deps.webhookSecret)) {
        throw new AppError("Invalid webhook signature.", 401, "UNAUTHORIZED");
      }

      const tsMs = Date.parse(timestampHeader);
      if (Number.isNaN(tsMs) || Math.abs(Date.now() - tsMs) > maxSkewMs) {
        throw new AppError("Webhook timestamp outside replay window.", 401, "REPLAY_REJECTED");
      }

      const parsed = carrierWebhookBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          parsed.error.issues[0]?.message ?? "Invalid carrier webhook payload.",
          400,
          "VALIDATION_ERROR"
        );
      }

      if (
        deps.authorizedSource &&
        parsed.data.sourceSystem !== deps.authorizedSource
      ) {
        throw new AppError("Unauthorized carrier webhook source.", 403, "FORBIDDEN_SOURCE");
      }

      const shipment = await deps.resolveShipmentByAwbAndBrand(
        parsed.data.awb,
        parsed.data.brandCode
      );
      if (!shipment) {
        throw new AppError("Shipment or brand not found.", 404, "SHIPMENT_NOT_FOUND");
      }

      const outcomeType =
        parsed.data.eventType === "shipment.delivered"
          ? RecoveryOutcomeType.DELIVERED
          : RecoveryOutcomeType.RTO;

      const occurredAt = new Date(parsed.data.occurredAt);
      const ingestion = await deps.outcomeService.ingestOutcomeEvent({
        idempotencyKey: `carrier-wh:${parsed.data.sourceSystem}:${parsed.data.externalEventId}`.slice(
          0,
          128
        ),
        brandId: shipment.brandId,
        shipmentId: shipment.id,
        ndrEventId: shipment.latestNdrEventId,
        outcomeType,
        // Verification derives strictly from HMAC + authorized source (never caller body)
        verificationStatus: OutcomeVerificationStatus.VERIFIED,
        provenance: DataProvenance.OBSERVED,
        sourceSystem: `TMS_${parsed.data.sourceSystem}`.slice(0, 64),
        sourceEventRef: parsed.data.externalEventId,
        occurredAt,
      });

      let attributionStatus: string | undefined;
      if (deps.shadowService && ingestion.status === "ACCEPTED") {
        const attr = await deps.shadowService.attributeShipmentOutcomeReward({
          shipmentId: shipment.id,
          brandId: shipment.brandId,
          outcomeEventId: undefined,
          outcomeType,
          occurredAt,
        });
        attributionStatus = attr.status;
      }

      sendSuccess(
        res,
        {
          ingestionStatus: ingestion.status,
          attributionStatus: attributionStatus ?? "NOT_APPLICABLE",
        },
        200
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}
