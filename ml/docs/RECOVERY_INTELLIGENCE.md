# Phase 4 — Recovery Prediction Intelligence

## 1. Provenance Separation
All records and API responses carry explicit provenance:
- `OBSERVED`: Verified telemetry from authoritative TMS events or persisted customer messages.
- `INFERRED`: Derived or model-estimated signals (never used to establish `DELIVERED` or `RTO`).
- `SIMULATED`: Synthetic/sandbox test fixtures (never presented as real customer outcomes).

## 2. Outcome Data Dictionary (`recovery_outcome_events`, `recovery_outcome_states`, `outcome_ingestion_errors`)
Separated lifecycle concepts (`RecoveryOutcomeType`):
- `CUSTOMER_ENGAGED`: Customer replied or engaged in the recovery conversation.
- `ACTION_ACCEPTED`: Customer agreed to a proposed recovery action.
- `REATTEMPT_SCHEDULED`: Reattempt scheduled in TMS (**never** treated as `DELIVERED`).
- `DELIVERED`: Physical delivery confirmed **only** by a `VERIFIED` `TMS*` source.
- `RTO`: Return-to-origin confirmed **only** by a `VERIFIED` `TMS*` source.
- `UNRESOLVED`: Workflow closed or timed out without confirmed resolution.
- `UNKNOWN`: Outcome evidence unavailable or indeterminate.

## 3. Ingestion, Deduplication & Conflict Detection
- Deduplicates by `idempotency_key` (`DUPLICATE` response without mutating history).
- Rejects `occurred_at < action_timestamp` and unverified `DELIVERED`/`RTO` events from non-TMS sources, recording rows in `outcome_ingestion_errors`.
- Detects conflicting terminal outcomes (`DELIVERED` after `RTO` or vice versa), marks `verification_status = CONFLICTING` and `has_conflict = true`, and preserves all original event rows.

## 4. Independent Prediction Targets & Readiness Gate
1. `CUSTOMER_ENGAGED`
2. `ACTION_ACCEPTED`
3. `DELIVERED_AFTER_ACTION`
4. `RTO`

Each target filters out any event recorded after `prediction_timestamp` (`event_ts <= prediction_timestamp`) and uses `GroupShuffleSplit` by `shipment_id`.
- **Current Status**: `NOT_READY` across all 4 targets (`ml/artifacts/recovery/*_readiness.json`).
- **Missing Evidence**: `data/raw/ndr_events.jsonl` (2,000 events) and `data/raw/sample_conversations.jsonl` (300 evaluation-only conversations) contain zero verified post-action `OBSERVED` `DELIVERED`/`RTO` outcomes. Minimum `200` verified `OBSERVED` records with `>= 20` positive and `>= 20` negative examples per target are required before training.

## 5. API Contract (`POST /predict/recovery`)
Returns `target_name`, `score` (`null` when `NOT_READY`), `model_version`, `prediction_timestamp`, `feature_data_version`, `readiness_status`, `is_calibrated_probability`, `calibration_status`, `data_provenance`, `reason_codes`, and `missing_evidence`.
