# ReRoutePilot — Testing & Evaluation Guide

## Automated Test Suites
- **Python ML (`pytest ml/tests -v`):** `25` tests covering NDR/Intent training & leakage checks, outcome deduplication/conflicts, 3-dimension readiness, checksum failure handling, LinUCB corrupted-state recovery, and 12-step E2E simulation.
- **Backend (`npm run test --workspace=@dellivery/backend`):** `179` tests across `16` files covering workflow state transitions, confirmation preservation, safety/opt-out, TMS reliability/reconciliation, jobs/takeovers, ops auth/brand scope, Phase 8 ingestion, and the 300-case evaluation harness.
- **Frontend (`npm run test --workspace=@dellivery/frontend`):** `8` tests across `3` files covering public/demo/playground flows, fragment token auth, and Operations Console 3-dimension readiness rendering.
- **Playwright E2E (`npx.cmd playwright test`):** `5` end-to-end browser journeys across Landing, Guided Demo, Customer Playground, Customer Chat, and all 11 Operations Console pages + mobile drawer.

## Reproducible ML Experiments
```powershell
$env:PYTHONPATH="ml/src"; ml\.venv\Scripts\python.exe ml\scripts\run_zero_cost_experiments.py
```
Generates `ml/artifacts/research/{lade_research_latest,recovery_experiment_latest,linucb_experiment_latest}.json`, `ml/artifacts/recovery/sim_model.joblib`, `sim_metadata.json`, and `ml/artifacts/decision/linucb_sim_state.json`.
