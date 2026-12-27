# ReRoutePilot — Phase 4 & Phase 5: Recovery Prediction & Decision Intelligence

## 1. Phase 8 Closure Findings & Fixes
- **Production Persistence**: `server.ts` wires `PrismaOutcomePersistenceAdapter` and `PrismaDecisionLogSink` into `RecoveryOutcomeService`, `DecisionShadowService`, `TmsOutcomeCollectorService`, `HistoricalOutcomeImporter`, and `createCarrierWebhookRouter` whenever `DATABASE_URL` is configured. Synthetic `DemoChatSessionService` sessions remain isolated from production `recovery_decision_logs` so demo turns never pollute operational training data.
- **Reward Attribution (`reward-v3`)**: Refined `attributeShipmentOutcomeReward` to require `executionStatus === "SUCCEEDED"`, matching `ndrEventId` when present, and `executedAt <= occurredAt`; removed penalties for human overrides (`0` penalty, tracked as metadata), customer opt-outs (`0` penalty, compliance signal), and TMS infrastructure failures (excluded from learning).
- **Historical Importer Dry-Run**: Added `dryRun: true` support to `HistoricalOutcomeImporter.importRows` and `POST /api/ops/intelligence/outcomes/import` so batches can be audited without writing operational rows.

## 2. End-to-End Architecture

```mermaid
flowchart LR
  NDR["Operational NDR"] --> Workflow["NdrRescueWorkflowEngine (DecisionShadowService)"]
  Workflow --> TMS["Actual TMS Execution (SUCCEEDED / FAILED)"]
  TMS --> Outcome["Verified Carrier Outcome (Webhook / Import / Collector)"]
  Outcome --> Persist["Persistent Outcome (recovery_outcome_events + recovery_outcome_states)"]
  Persist --> Reward["Delayed Reward Attribution (recovery_reward_events, reward-v3)"]
  Persist --> Phase4["Phase 4 Recovery Training (recovery_trainer.py)"]
  Reward --> Phase5["Phase 5 Decision Learning (linucb.py)"]
  Phase5 --> OPE["Offline Evaluation (offline_eval.py)"]
  Phase4 --> Promote["Controlled Model Promotion (NOT_READY until verified)"]
  OPE --> Promote
```

## 3. Data Sources & Provenance
- **Provenance Labels**: `OBSERVED` (verified TMS/carrier telemetry), `INFERRED` (model estimates), `SIMULATED` (test/demo fixtures; strictly excluded from training).
- **Protected Evaluation Set**: `data/raw/sample_conversations.jsonl` (`300` conversations / `499` messages) remains strictly evaluation-only (`EVALUATION_ONLY_NEVER_TRAIN`).
- **NDR Events**: `data/raw/ndr_events.jsonl` (`2,000` events) has no delivery/RTO outcome labels; `courier_remark` is excluded to prevent target leakage.

## 4. Phase 4 — Labels, Features, Leakage Prevention & Evaluation
- **Independent Targets**: `CUSTOMER_ENGAGED`, `ACTION_ACCEPTED`, `DELIVERED_AFTER_ACTION`, `RTO`.
- **Leakage-Safe Features (`RECOVERY_ALL_FEATURES`)**: `brand`, `reason_code`, `payment_mode`, `city`, `pincode_prefix2`, `action_attempted`, `cod_amount`, `attempt_no`, `prior_event_count` (strictly `occurred_at <= prediction_timestamp`).
- **Models Compared**: `DummyClassifier(most_frequent)`, `LogisticRegression(class_weight="balanced")`, `RandomForestClassifier`, `HistGradientBoostingClassifier`.
- **Splits & Metrics**: Temporal-ordered `GroupShuffleSplit` by `shipment_id`; reports `accuracy`, `precision`, `recall`, `macro_f1`, `pr_auc`, `roc_auc`, `brier_score`, `confusion_matrix`.
- **Readiness Gate**: `MIN_OBSERVED_SAMPLES = 200`, `MIN_CLASS_COUNT = 20` per target (`ml/src/reroutepilot_ml/models/recovery_trainer.py`). Currently **`NOT_READY`** (`0` verified operational outcomes).

## 5. Phase 5 — Reward Function, LinUCB, Offline Evaluation & Shadow Mode
- **Reward Policy (`reward-v3`)**: `DELIVERED` (`+1.0`), `RTO` (`-0.5`), `policyViolation` (`-1.0`), `customerRefused` (`-0.2`), `customerOptedOut` (`0`), `humanOverridden` (`0`), `tmsExecutionFailed` (`0` / excluded), `customerSilent` (`NOT_APPLICABLE_SILENCE`, `0`), pending/reattempt (`PENDING`, `0`).
- **LinUCB (`ml/src/reroutepilot_ml/models/linucb.py`)**: Disjoint LinUCB (`alpha = 0.25`, 12-dim PII-free `DecisionContextV1`), deterministic `evaluateActionEligibility` pre-filtering, `min_training_samples = 100`.
- **Offline Evaluation (`ml/src/reroutepilot_ml/models/offline_eval.py`)**: Temporal 70/30 split with replay & clipped IPS (`min_propensity = 0.05`); returns `INSUFFICIENT_DATA` below `100` eligible pairs.
- **Shadow Mode**: Enforced (`shadow_mode: true`); autonomous exploration is disabled. Currently **`NOT_READY`**.

## 6. API Contracts, Artifacts & Reproducible Commands
- **FastAPI**: `POST /predict/recovery`, `POST /recommend/decision`, `POST /schedule/recommend`, `GET /diagnostics/readiness`.
- **Backend**: `GET /api/ops/intelligence/overview`, `GET /api/ops/intelligence/diagnostics`, `POST /api/ops/intelligence/outcomes/sync`, `POST /api/ops/intelligence/outcomes/import`, `POST /api/webhooks/carrier/outcomes`.
- **Artifacts**: `ml/artifacts/recovery/*_readiness.json`, `ml/artifacts/decision/readiness.json`.
- **Reproducible Commands**:
```powershell
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\python.exe ml/scripts/check_readiness.py
ml\.venv\Scripts\python.exe -m pytest ml/tests -v
npm run db:validate; npx prisma migrate status --schema apps/backend/prisma/schema.prisma
npm run typecheck; npm run lint; npm run build; npm test
```

## 7. Environment Variables, Deployment & Limitations
- **Env Vars**: `DATABASE_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_RATE_LIMIT_PER_MIN`, `CARRIER_WEBHOOK_SECRET`, `CARRIER_WEBHOOK_SOURCE`, `CARRIER_WEBHOOK_MAX_SKEW_SECONDS`, `OUTCOME_SYNC_ENABLED`, `OUTCOME_SYNC_INTERVAL_MS`, `OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE`.
- **Known Limitations**: External TMS sandbox has no physical `DELIVERED` or courier RTO-completion feed, and local PostgreSQL currently has `0` operational rows. Both Phase 4 and Phase 5 remain `NOT_READY` until verified carrier/operational data is ingested.
