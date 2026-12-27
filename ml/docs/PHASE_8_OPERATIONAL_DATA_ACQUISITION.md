# Phase 8 — Operational Data Acquisition & Intelligence Instrumentation

## 1. Architecture & Data Flow

```mermaid
flowchart LR
  TMS["TMS Sandbox / Production API"] --> Collector["TmsOutcomeCollectorService (BackgroundJobWorker + Ops Sync)"]
  Carrier["Carrier / 3PL Webhook (HMAC-SHA256)"] --> Webhook["POST /api/webhooks/carrier/outcomes"]
  Export["Anonymized Historical JSONL/CSV Export"] --> Importer["HistoricalOutcomeImporter (POST /api/ops/intelligence/outcomes/import)"]
  Collector --> Ingestion["RecoveryOutcomeService (Idempotent + Conflict Check)"]
  Webhook --> Ingestion
  Importer --> Ingestion
  Ingestion --> OutcomeDB["PostgreSQL: recovery_outcome_events + recovery_outcome_states"]
  OutcomeDB --> Attribution["DecisionShadowService.attributeShipmentOutcomeReward"]
  Workflow["NdrRescueWorkflowEngine (Shadow + Execution Tracking)"] --> DecisionDB["PostgreSQL: recovery_decision_logs"]
  DecisionDB --> Attribution
  Attribution --> RewardDB["PostgreSQL: recovery_reward_events (reward-v2)"]
  OutcomeDB --> Readiness["Phase 4 Readiness Gate (recovery_trainer.py)"]
  RewardDB --> Readiness5["Phase 5 Readiness Gate (linucb.py)"]
  Readiness --> Train["Training & Offline Evaluation (when READY)"]
  Readiness5 --> Train
```

## 2. Persistence Adapters
- **`PrismaOutcomePersistenceAdapter`** (`apps/backend/src/modules/intelligence/prisma-outcome.adapter.ts`):
  - Executes `recovery_outcome_events` creation and `recovery_outcome_states` upsert inside one `prisma.$transaction`.
  - Preserves all historical events (never overwrites or deletes conflicting terminal outcomes).
  - Records rejected/conflicting payloads in `outcome_ingestion_errors`.
- **`PrismaDecisionLogSink`** (`apps/backend/src/modules/intelligence/prisma-decision.sink.ts`):
  - Persists `recovery_decision_logs` idempotently by UUID `id`.
  - Uses conditional `updateMany({ where: { id, executionStatus: null } })` so concurrent requests cannot overwrite an already-recorded execution.
  - Enforces `@@unique([decisionId, rewardVersion])` on `recovery_reward_events` (catching `P2002` as `DUPLICATE`).

## 3. Decision & Execution Lifecycle
1. **Recommendation**: `DecisionShadowService.evaluateAndLogShadowDecision` logs eligible actions, policy exclusions, and shadow recommendation (`NOT_READY` when untrained).
2. **Execution**: `NdrRescueWorkflowEngine` calls `recordShadowExecution` after TMS write-backs (`SUCCEEDED` / `FAILED`), keeping recommendation separate from execution.
3. **Human Override**: Recorded explicitly via `humanOverridden` and `overrideReason`.
4. **Delayed Reward Attribution (`reward-v2`)**:
   - Verified `DELIVERED`: `+1.0`
   - Verified `RTO`: `-0.5`
   - Customer opt-out: `-0.4` | Refusal: `-0.2` | TMS execution failure: `-0.1` | Human override: `-0.05`
   - Customer silence (`NOT_APPLICABLE_SILENCE`) or pending/reattempt/unknown outcomes (`PENDING`): `0`
   - Outcomes are attributed **only** to executed decisions (`SUCCEEDED`/`OVERRIDDEN`) whose `executedAt <= occurredAt`.

## 4. Collector Schedule & Rate Limits
- Wired into `BackgroundJobWorker` via `outcomeSync` (`OUTCOME_SYNC_ENABLED`, `OUTCOME_SYNC_INTERVAL_MS`, `OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE`).
- Uses `TmsClient.listAllNdrs` (`per_page=50`) and bounds `getShipment` lookups per cycle, respecting the `30 req/min` TMS rate limit (`TMS_RATE_LIMIT_PER_MIN`) with an in-flight overlap guard.
- Manual operator trigger: `POST /api/ops/intelligence/outcomes/sync` (requires `requireOpsAuth` and `resolveAuthorizedBrandScope`).

## 5. Authoritative Carrier Webhook & Historical Importer
- **Webhook (`POST /api/webhooks/carrier/outcomes`)**:
  - Fails closed (`503`) if `CARRIER_WEBHOOK_SECRET` is not configured.
  - Validates `X-Webhook-Signature` (`sha256=<hex>`) over raw request body with `crypto.timingSafeEqual` and `X-Webhook-Timestamp` within `CARRIER_WEBHOOK_MAX_SKEW_SECONDS` (default `300s`).
  - Accepts `shipment.delivered` and `shipment.rto_completed`; verification is derived from HMAC + authorized source (`CARRIER_WEBHOOK_SOURCE`), never caller-supplied flags.
- **Historical Importer (`POST /api/ops/intelligence/outcomes/import`)**:
  - Validates each row (`awb`, `brandCode`, `ndrReason`, `finalOutcome`, `outcomeTimestamp`, `sourceIdentifier`), rejects `SIMULATED` provenance, enforces brand scope, and triggers delayed reward attribution.

## 6. Readiness Requirements & Environment Variables
- **Phase 4 (`ml/src/reroutepilot_ml/models/recovery_trainer.py`)**: `MIN_OBSERVED_SAMPLES = 200`, `MIN_CLASS_COUNT = 20` per target (`OBSERVED` + `VERIFIED`). Currently **`NOT_READY`**.
- **Phase 5 (`ml/src/reroutepilot_ml/models/linucb.py`)**: `MIN_DECISION_REWARD_SAMPLES = 100` (`OBSERVED` executed decision + verified reward). Currently **`NOT_READY`** in shadow mode.
- **New Environment Variables**:
  - `CARRIER_WEBHOOK_SECRET`, `CARRIER_WEBHOOK_SOURCE`, `CARRIER_WEBHOOK_MAX_SKEW_SECONDS`
  - `OUTCOME_SYNC_ENABLED`, `OUTCOME_SYNC_INTERVAL_MS`, `OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE`

## 7. Reproducibility Commands
```powershell
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\python.exe ml/scripts/check_readiness.py
ml\.venv\Scripts\python.exe -m pytest ml/tests -v
npm run db:validate; npm run typecheck; npm run lint; npm run build; npm test
```
