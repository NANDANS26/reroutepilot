# ReRoutePilot — Recovery Prediction Readiness Report

## Status

**`Not Ready`** (`NOT_READY`)

## Readiness Pipeline & Current Evidence

- **Collected Verified Observed Outcomes**: `0 / 200` (`200` remaining).
- **Pipeline Components Implemented**:
  - Outcome ingestion & deduplication (`RecoveryOutcomeService`, `PrismaOutcomePersistenceAdapter`, `TmsOutcomeCollectorService`, `HistoricalOutcomeImporter`, `carrier-webhook.routes.ts`).
  - Provenance separation (`OBSERVED` vs `INFERRED` vs `SIMULATED`); synthetic demo/playground records never enter the real-world training dataset.
  - Leakage-safe feature extraction & Python ML readiness gate (`ml/src/reroutepilot_ml/`).
- **Blocker Reason**: Minimum `200` verified `OBSERVED` post-action `DELIVERED`/`RTO` outcomes are required before training. The TMS sandbox currently exposes NDR intake and reattempt scheduling without completed physical `DELIVERED` telemetry.
- **UI Visibility**: `/ops/intelligence` displays `Collected 0 / 200 verified observed outcomes (200 remaining)` without fabricating outcomes or forcing a `Ready` badge.
