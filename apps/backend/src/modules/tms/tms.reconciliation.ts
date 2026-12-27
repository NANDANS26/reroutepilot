import type { TmsTenantCredentials } from "./tms.auth";
import type { TmsClient } from "./tms.client";
import type { TmsOperationStore } from "./tms.idempotency";
import type {
  TmsOperationRecord,
  TmsReconciliationEvidence,
  TmsShipmentResponse,
  TmsShipmentTimelineEntry,
} from "./tms.types";

const CLOCK_SKEW_TOLERANCE_MS = 5_000;

function getEntryEventText(entry: TmsShipmentTimelineEntry): string {
  return String(entry.event ?? entry.type ?? entry.status ?? "").toLowerCase();
}

function isEntryNotBeforeOperationStart(
  entry: TmsShipmentTimelineEntry,
  operationStartedAt: Date | null | undefined
): boolean {
  if (!operationStartedAt) {
    return true;
  }
  const rawTs = entry.at ?? entry.timestamp;
  if (typeof rawTs !== "string") {
    return true;
  }
  const parsed = Date.parse(rawTs);
  if (Number.isNaN(parsed)) {
    return true;
  }
  return parsed >= operationStartedAt.getTime() - CLOCK_SKEW_TOLERANCE_MS;
}

function matchesNdrIfPresent(
  entry: TmsShipmentTimelineEntry,
  ndrEventId: string | null | undefined
): boolean {
  const entryNdrId = entry.ndr_id ?? entry.ndrEventId;
  if (!ndrEventId || typeof entryNdrId !== "string") {
    return true;
  }
  return entryNdrId === ndrEventId;
}

/**
 * Evaluates whether the observed TMS shipment state/timeline contains concrete,
 * operation-specific evidence that the intended operation succeeded remotely.
 *
 * Rules (Phase 07 hardened):
 * - A matching current shipment status or address alone does NOT prove an operation succeeded.
 * - A later shipment state (such as `delivered`) does NOT prove an earlier RTO failed.
 * - Timeline entries older than `operation.startedAt` or tagged with another `ndr_id` are ignored.
 * - When operation-specific evidence is unavailable or ambiguous, returns `INCONCLUSIVE`
 *   so `UNKNOWN` is preserved rather than risking a false positive or false failure.
 */
export function evaluateReconciliationEvidence(
  operation: TmsOperationRecord,
  shipment: TmsShipmentResponse
): TmsReconciliationEvidence {
  const timeline = Array.isArray(shipment.timeline) ? shipment.timeline : [];
  const meta = operation.requestMetadata ?? {};

  const freshTimeline = timeline.filter(
    (entry) =>
      isEntryNotBeforeOperationStart(entry, operation.startedAt) &&
      matchesNdrIfPresent(entry, operation.ndrEventId)
  );

  switch (operation.operationType) {
    case "SCHEDULE_REATTEMPT": {
      const expectedDate = typeof meta.date === "string" ? meta.date : undefined;
      const expectedSlot =
        typeof meta.slot === "string" ? meta.slot.toLowerCase() : undefined;

      const matchedEntry = freshTimeline.find((entry) => {
        const eventName = getEntryEventText(entry);
        const isReattempt = eventName.includes("reattempt") || eventName.includes("reschedul");
        if (!isReattempt) {
          return false;
        }
        const dateMatches = expectedDate ? entry.date === expectedDate : true;
        const slotMatches = expectedSlot
          ? String(entry.slot ?? "").toLowerCase() === expectedSlot
          : true;
        return dateMatches && slotMatches;
      });

      if (matchedEntry) {
        return {
          reconciled: true,
          outcome: "SUCCEEDED",
          matchedBy: "timeline_reattempt_entry",
          observedStatus: shipment.status,
          summary: "Matched fresh reattempt event (date + slot) in TMS shipment timeline.",
        };
      }

      return {
        reconciled: false,
        outcome: "INCONCLUSIVE",
        observedStatus: shipment.status,
        summary:
          "No fresh matching reattempt timeline entry (date + slot) found; preserving UNKNOWN.",
      };
    }

    case "UPDATE_ADDRESS": {
      const expectedPincode = typeof meta.pincode === "string" ? meta.pincode : undefined;

      // Address match alone on shipment.address is NOT sufficient (shipment may already
      // have contained that address before this operation). Require fresh timeline evidence.
      const hasAddressTimeline = freshTimeline.some((entry) => {
        const eventName = getEntryEventText(entry);
        const isAddr = eventName.includes("address");
        if (!isAddr) return false;
        return expectedPincode && entry.pincode ? entry.pincode === expectedPincode : true;
      });

      if (hasAddressTimeline) {
        return {
          reconciled: true,
          outcome: "SUCCEEDED",
          matchedBy: "timeline_address_entry",
          observedStatus: shipment.status,
          summary: "Matched fresh address update event in TMS shipment timeline.",
        };
      }

      return {
        reconciled: false,
        outcome: "INCONCLUSIVE",
        observedStatus: shipment.status,
        summary:
          "No fresh address-update timeline entry found (current address alone is inconclusive); preserving UNKNOWN.",
      };
    }

    case "SWITCH_PAYMENT_MODE": {
      const hasPrepaidTimeline = freshTimeline.some((entry) => {
        const eventName = getEntryEventText(entry);
        return (
          eventName.includes("prepaid") ||
          eventName.includes("payment_mode") ||
          String(entry.mode ?? "").toLowerCase() === "prepaid"
        );
      });

      const previousWasCod = String(meta.previousPaymentMode ?? "").toUpperCase() === "COD";
      const remoteIsPrepaid = (shipment.payment_mode ?? "").toLowerCase() === "prepaid";

      // Only accept state transition if we explicitly recorded previousPaymentMode === "COD"
      // before dispatch, or if a fresh timeline entry confirms the prepaid switch.
      if (hasPrepaidTimeline || (previousWasCod && remoteIsPrepaid)) {
        return {
          reconciled: true,
          outcome: "SUCCEEDED",
          matchedBy: hasPrepaidTimeline
            ? "timeline_prepaid_entry"
            : "cod_to_prepaid_state_transition",
          observedStatus: shipment.status,
          summary: "TMS confirms COD-to-prepaid transition.",
        };
      }

      return {
        reconciled: false,
        outcome: "INCONCLUSIVE",
        observedStatus: shipment.status,
        summary: "No conclusive COD-to-prepaid transition evidence observed; preserving UNKNOWN.",
      };
    }

    case "CONFIRM_RTO": {
      const hasRtoTimeline = freshTimeline.some((entry) =>
        getEntryEventText(entry).includes("rto")
      );
      if (hasRtoTimeline) {
        return {
          reconciled: true,
          outcome: "SUCCEEDED",
          matchedBy: "timeline_rto_entry",
          observedStatus: shipment.status,
          summary: "Matched fresh RTO confirmation entry in TMS shipment timeline.",
        };
      }

      return {
        reconciled: false,
        outcome: "INCONCLUSIVE",
        observedStatus: shipment.status,
        summary:
          "No fresh RTO timeline confirmation observed (shipment status alone is inconclusive); preserving UNKNOWN.",
      };
    }

    case "OPT_OUT": {
      const hasOptOutTimeline = freshTimeline.some((entry) => {
        const text = getEntryEventText(entry);
        return text.includes("opt_out") || text.includes("opt-out") || text.includes("optout");
      });
      if (hasOptOutTimeline) {
        return {
          reconciled: true,
          outcome: "SUCCEEDED",
          matchedBy: "timeline_opt_out_entry",
          observedStatus: shipment.status,
          summary: "Matched fresh opt-out entry in TMS shipment timeline.",
        };
      }

      return {
        reconciled: false,
        outcome: "INCONCLUSIVE",
        observedStatus: shipment.status,
        summary: "No fresh opt-out timeline entry observed; preserving UNKNOWN.",
      };
    }
  }
}

export class TmsReconciliationService {
  constructor(
    private readonly client: TmsClient,
    private readonly store: TmsOperationStore
  ) {}

  async reconcileUnknownOperation(
    credentials: TmsTenantCredentials,
    awb: string,
    idempotencyKey: string
  ): Promise<{
    operation: TmsOperationRecord;
    evidence: TmsReconciliationEvidence;
  }> {
    const operation = await this.store.findByIdempotencyKey(idempotencyKey);
    if (!operation) {
      throw new Error(`No TMS operation found for idempotency key: ${idempotencyKey}`);
    }

    if (operation.status !== "UNKNOWN") {
      return {
        operation,
        evidence: {
          reconciled: operation.status === "SUCCEEDED" || operation.status === "FAILED",
          outcome:
            operation.status === "SUCCEEDED"
              ? "SUCCEEDED"
              : operation.status === "FAILED"
                ? "FAILED"
                : "INCONCLUSIVE",
          matchedBy: operation.status === "SUCCEEDED" ? "already_succeeded" : undefined,
          summary: `Operation is already in status ${operation.status}; reconciliation skipped.`,
        },
      };
    }

    const shipment = await this.client.getShipment(credentials, awb);
    const evidence = evaluateReconciliationEvidence(operation, shipment);

    if (evidence.outcome === "SUCCEEDED") {
      const updated = await this.store.markSucceeded(operation.id, {
        reconciled: true,
        matchedBy: evidence.matchedBy,
        observedStatus: evidence.observedStatus,
        summary: evidence.summary,
      });
      return { operation: updated, evidence };
    }

    if (evidence.outcome === "FAILED") {
      const updated = await this.store.markFailed(
        operation.id,
        "RECONCILIATION_CONFIRMED_FAILURE",
        evidence.summary
      );
      return { operation: updated, evidence };
    }

    // Keep UNKNOWN strictly preserved for human review / later reconciliation retry.
    return { operation, evidence };
  }
}
