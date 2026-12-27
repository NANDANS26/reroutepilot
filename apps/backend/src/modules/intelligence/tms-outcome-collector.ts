import {
  DataProvenance,
  OutcomeVerificationStatus,
  RecoveryOutcomeType,
} from "@prisma/client";
import type { TmsClient, TmsShipmentResponse, TmsTenantCredentials } from "../tms";
import type { DecisionShadowService } from "./decision-shadow.service";
import type { RecoveryOutcomeService } from "./recovery-outcome.service";

export interface TmsOutcomeSyncTarget {
  brandId: string;
  shipmentId: string;
  ndrEventId?: string;
  awb: string;
}

export interface TmsOutcomeSyncSummary {
  shipmentsChecked: number;
  accepted: number;
  duplicates: number;
  conflicts: number;
  rejected: number;
  errors: number;
  skippedUnmapped: number;
}

export interface CollectorStatusSnapshot {
  lastRunAt: string | null;
  inProgress: boolean;
  successCount: number;
  failureCount: number;
  shipmentsInspected: number;
  eventsIngested: number;
  duplicates: number;
  conflicts: number;
  lastError: string | null;
}

function mapTmsEventToOutcome(eventOrStatus: string): RecoveryOutcomeType | null {
  const normalized = eventOrStatus.trim().toUpperCase();
  if (normalized === "DELIVERED") return RecoveryOutcomeType.DELIVERED;
  if (normalized === "RTO" || normalized === "RTO_CONFIRMED") return RecoveryOutcomeType.RTO;
  if (normalized === "REATTEMPT_SCHEDULED") return RecoveryOutcomeType.REATTEMPT_SCHEDULED;
  if (normalized === "NDR" || normalized === "DELIVERY_FAILED") return RecoveryOutcomeType.UNRESOLVED;
  return null;
}

/**
 * Collects authoritative shipment status and timeline transitions from the TMS API
 * and feeds them into RecoveryOutcomeService idempotently.
 * Never treats REATTEMPT_SCHEDULED as DELIVERED.
 */
export class TmsOutcomeCollectorService {
  private readonly status: CollectorStatusSnapshot = {
    lastRunAt: null,
    inProgress: false,
    successCount: 0,
    failureCount: 0,
    shipmentsInspected: 0,
    eventsIngested: 0,
    duplicates: 0,
    conflicts: 0,
    lastError: null,
  };

  constructor(
    private readonly tmsClient: TmsClient,
    private readonly outcomeService: RecoveryOutcomeService,
    private readonly shadowService?: DecisionShadowService
  ) {}

  getStatusSnapshot(): CollectorStatusSnapshot {
    return { ...this.status };
  }

  async collectFromTms(
    credentials: TmsTenantCredentials,
    params: {
      resolveShipmentByAwb: (
        awb: string
      ) => Promise<{ brandId: string; shipmentId: string; ndrEventId?: string } | null>;
      maxShipmentsPerCycle?: number;
      includeOpen?: boolean;
      maxOpenPages?: number;
      correlationId?: string;
    }
  ): Promise<TmsOutcomeSyncSummary> {
    if (this.status.inProgress) {
      return {
        shipmentsChecked: 0,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        rejected: 0,
        errors: 0,
        skippedUnmapped: 0,
      };
    }

    this.status.inProgress = true;
    const maxPerCycle = params.maxShipmentsPerCycle ?? 25;
    const targets: TmsOutcomeSyncTarget[] = [];
    const seenAwbs = new Set<string>();

    try {
      const closedPage = await this.tmsClient.listAllNdrs(
        credentials,
        { status: "closed", perPage: 50, maxPages: 10 },
        { correlationId: params.correlationId }
      );
      for (const item of closedPage.items) {
        if (!item.awb || seenAwbs.has(item.awb)) continue;
        seenAwbs.add(item.awb);
        const resolved = await params.resolveShipmentByAwb(item.awb);
        if (resolved) {
          targets.push({ ...resolved, awb: item.awb });
        }
        if (targets.length >= maxPerCycle) break;
      }

      if (params.includeOpen && targets.length < maxPerCycle) {
        const openPage = await this.tmsClient.listAllNdrs(
          credentials,
          { status: "open", perPage: 50, maxPages: params.maxOpenPages ?? 2 },
          { correlationId: params.correlationId }
        );
        for (const item of openPage.items) {
          if (!item.awb || seenAwbs.has(item.awb)) continue;
          seenAwbs.add(item.awb);
          const resolved = await params.resolveShipmentByAwb(item.awb);
          if (resolved) {
            targets.push({ ...resolved, awb: item.awb });
          }
          if (targets.length >= maxPerCycle) break;
        }
      }

      const summary = await this.syncShipmentOutcomes(
        credentials,
        targets,
        params.correlationId
      );
      summary.skippedUnmapped = Math.max(0, seenAwbs.size - targets.length);
      this.status.successCount += 1;
      this.status.lastError = null;
      return summary;
    } catch (err) {
      this.status.failureCount += 1;
      this.status.lastError = err instanceof Error ? err.message : "Collector cycle failed";
      throw err;
    } finally {
      this.status.lastRunAt = new Date().toISOString();
      this.status.inProgress = false;
    }
  }

  async syncShipmentOutcomes(
    credentials: TmsTenantCredentials,
    targets: TmsOutcomeSyncTarget[],
    correlationId?: string
  ): Promise<TmsOutcomeSyncSummary> {
    const summary: TmsOutcomeSyncSummary = {
      shipmentsChecked: 0,
      accepted: 0,
      duplicates: 0,
      conflicts: 0,
      rejected: 0,
      errors: 0,
      skippedUnmapped: 0,
    };

    for (const target of targets) {
      summary.shipmentsChecked += 1;
      this.status.shipmentsInspected += 1;
      let shipment: TmsShipmentResponse;
      try {
        shipment = await this.tmsClient.getShipment(credentials, target.awb, {
          correlationId,
        });
      } catch {
        summary.errors += 1;
        continue;
      }

      const candidates: Array<{ outcomeType: RecoveryOutcomeType; at: Date; ref: string }> = [];
      for (const entry of shipment.timeline ?? []) {
        const rawCode = String(entry.event ?? entry.status ?? entry.type ?? "");
        const mapped = mapTmsEventToOutcome(rawCode);
        if (!mapped) continue;
        const atStr = entry.at ?? entry.timestamp;
        const at = atStr ? new Date(atStr) : new Date();
        if (Number.isNaN(at.getTime())) continue;
        candidates.push({
          outcomeType: mapped,
          at,
          ref: `${rawCode}:${at.toISOString()}`,
        });
      }

      if (candidates.length === 0 && shipment.status) {
        const mappedStatus = mapTmsEventToOutcome(shipment.status);
        if (mappedStatus) {
          candidates.push({
            outcomeType: mappedStatus,
            at: new Date(),
            ref: `STATUS:${shipment.status}`,
          });
        }
      }

      for (const c of candidates) {
        const res = await this.outcomeService.ingestOutcomeEvent({
          idempotencyKey: `tms-outcome:${target.awb}:${c.ref}`.slice(0, 128),
          brandId: target.brandId,
          shipmentId: target.shipmentId,
          ndrEventId: target.ndrEventId,
          outcomeType: c.outcomeType,
          verificationStatus:
            c.outcomeType === RecoveryOutcomeType.DELIVERED ||
            c.outcomeType === RecoveryOutcomeType.RTO ||
            c.outcomeType === RecoveryOutcomeType.REATTEMPT_SCHEDULED
              ? OutcomeVerificationStatus.VERIFIED
              : OutcomeVerificationStatus.UNVERIFIED,
          provenance: DataProvenance.OBSERVED,
          sourceSystem: "TMS_API",
          sourceEventRef: c.ref.slice(0, 128),
          occurredAt: c.at,
        });
        if (res.status === "ACCEPTED") {
          summary.accepted += 1;
          this.status.eventsIngested += 1;
          if (
            this.shadowService &&
            (c.outcomeType === RecoveryOutcomeType.DELIVERED ||
              c.outcomeType === RecoveryOutcomeType.RTO)
          ) {
            await this.shadowService.attributeShipmentOutcomeReward({
              shipmentId: target.shipmentId,
              brandId: target.brandId,
              ndrEventId: target.ndrEventId,
              outcomeType: c.outcomeType,
              occurredAt: c.at,
            });
          }
        } else if (res.status === "DUPLICATE") {
          summary.duplicates += 1;
          this.status.duplicates += 1;
        } else if (res.status === "CONFLICT") {
          summary.conflicts += 1;
          this.status.conflicts += 1;
        } else {
          summary.rejected += 1;
        }
      }
    }

    return summary;
  }
}
