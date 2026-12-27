import { randomUUID } from "node:crypto";
import {
  DataProvenance,
  OutcomeVerificationStatus,
  RecoveryActionCode,
  RecoveryOutcomeType,
} from "@prisma/client";
import { z } from "zod";
import type { DecisionShadowService } from "./decision-shadow.service";
import type { RecoveryOutcomeService } from "./recovery-outcome.service";

const historicalRowSchema = z.object({
  awb: z.string().trim().min(3).max(64),
  brandCode: z.string().trim().min(1).max(64),
  ndrReason: z.string().trim().min(1).max(64),
  actualAction: z.nativeEnum(RecoveryActionCode).optional(),
  actionTimestamp: z.iso.datetime({ offset: true }).optional(),
  finalOutcome: z.enum(["DELIVERED", "RTO", "UNRESOLVED"]),
  outcomeTimestamp: z.iso.datetime({ offset: true }),
  sourceIdentifier: z.string().trim().min(1).max(64),
  provenance: z.enum(["OBSERVED"]).default("OBSERVED"),
});

export interface HistoricalImportSummary {
  batchId: string;
  dryRun: boolean;
  totalRows: number;
  accepted: number;
  duplicates: number;
  conflicts: number;
  rejected: number;
  errors: Array<{ rowIndex: number; reason: string }>;
}

export class HistoricalOutcomeImporter {
  constructor(
    private readonly outcomeService: RecoveryOutcomeService,
    private readonly shadowService?: DecisionShadowService
  ) {}

  async importRows(
    rows: unknown[],
    resolveShipmentByAwbAndBrand: (
      awb: string,
      brandCode: string
    ) => Promise<{ id: string; brandId: string; latestNdrEventId?: string } | null>,
    authorizedBrandIds: string[] | null,
    options: { dryRun?: boolean } = {}
  ): Promise<HistoricalImportSummary> {
    const batchId = `imp_${randomUUID().slice(0, 12)}`;
    const dryRun = Boolean(options.dryRun);
    const summary: HistoricalImportSummary = {
      batchId,
      dryRun,
      totalRows: rows.length,
      accepted: 0,
      duplicates: 0,
      conflicts: 0,
      rejected: 0,
      errors: [],
    };

    for (let idx = 0; idx < rows.length; idx++) {
      const parsed = historicalRowSchema.safeParse(rows[idx]);
      if (!parsed.success) {
        summary.rejected += 1;
        summary.errors.push({
          rowIndex: idx,
          reason: parsed.error.issues[0]?.message ?? "Invalid historical outcome row.",
        });
        continue;
      }

      const row = parsed.data;
      const shipment = await resolveShipmentByAwbAndBrand(row.awb, row.brandCode);
      if (!shipment) {
        summary.rejected += 1;
        summary.errors.push({ rowIndex: idx, reason: "Shipment or brand not found." });
        continue;
      }

      if (authorizedBrandIds && !authorizedBrandIds.includes(shipment.brandId)) {
        summary.rejected += 1;
        summary.errors.push({ rowIndex: idx, reason: "Brand outside operator scope." });
        continue;
      }

      const outcomeType =
        row.finalOutcome === "DELIVERED"
          ? RecoveryOutcomeType.DELIVERED
          : row.finalOutcome === "RTO"
            ? RecoveryOutcomeType.RTO
            : RecoveryOutcomeType.UNRESOLVED;

      const occurredAt = new Date(row.outcomeTimestamp);
      const actionTimestamp = row.actionTimestamp ? new Date(row.actionTimestamp) : undefined;

      if (actionTimestamp && occurredAt < actionTimestamp) {
        summary.rejected += 1;
        summary.errors.push({
          rowIndex: idx,
          reason: "outcomeTimestamp cannot precede actionTimestamp.",
        });
        continue;
      }

      if (dryRun) {
        summary.accepted += 1;
        continue;
      }

      const res = await this.outcomeService.ingestOutcomeEvent({
        idempotencyKey: `hist:${row.sourceIdentifier}:${row.awb}:${row.finalOutcome}:${row.outcomeTimestamp}`.slice(
          0,
          128
        ),
        brandId: shipment.brandId,
        shipmentId: shipment.id,
        ndrEventId: shipment.latestNdrEventId,
        outcomeType,
        verificationStatus:
          outcomeType === RecoveryOutcomeType.UNRESOLVED
            ? OutcomeVerificationStatus.UNVERIFIED
            : OutcomeVerificationStatus.VERIFIED,
        provenance: DataProvenance.OBSERVED,
        sourceSystem: `TMS_IMPORT_${row.sourceIdentifier}`.slice(0, 64),
        sourceEventRef: batchId,
        actionAttempted: row.actualAction,
        actionTimestamp,
        occurredAt,
      });

      if (res.status === "ACCEPTED") {
        summary.accepted += 1;
        if (
          this.shadowService &&
          (outcomeType === RecoveryOutcomeType.DELIVERED ||
            outcomeType === RecoveryOutcomeType.RTO)
        ) {
          await this.shadowService.attributeShipmentOutcomeReward({
            shipmentId: shipment.id,
            brandId: shipment.brandId,
            outcomeType,
            occurredAt,
          });
        }
      } else if (res.status === "DUPLICATE") {
        summary.duplicates += 1;
      } else if (res.status === "CONFLICT") {
        summary.conflicts += 1;
      } else {
        summary.rejected += 1;
        summary.errors.push({ rowIndex: idx, reason: res.reason ?? "Rejected" });
      }
    }

    return summary;
  }
}
