# Model Deployment Guide

## 1. Environment Variables
- `ML_SERVICE_URL` (backend, default `http://127.0.0.1:8000`)
- `ML_TIMEOUT_MS` (backend request timeout in ms)
- `ML_ARTIFACTS_DIR` (Python ML service artifact root, default `ml/artifacts`)
- `DATABASE_URL` (PostgreSQL connection string for operational logs, outcomes, and rewards)
- `CARRIER_WEBHOOK_SECRET`, `CARRIER_WEBHOOK_SOURCE`, `TMS_BASE_URL`, `TMS_API_KEY`

## 2. Reproducible Training & Startup Commands
```powershell
# 1. Re-run reproducible zero-cost experiments & generate artifacts
$env:PYTHONPATH="ml/src"; ml\.venv\Scripts\python.exe ml\scripts\run_zero_cost_experiments.py

# 2. Start Python ML inference service
$env:PYTHONPATH="ml/src"; ml\.venv\Scripts\python.exe -m uvicorn reroutepilot_ml.inference.app:app --host 127.0.0.1 --port 8000

# 3. Start Backend & Frontend
npm run dev:backend
npm run dev:frontend
```

## 3. Health, Readiness & Failure Recovery
- `GET /health` returns service liveness (`status: "ok"`).
- `GET /ready` verifies NDR & Intent artifacts are loaded (`503` if missing).
- `GET /diagnostics/readiness` exposes 7-stage Recovery Prediction and 9-stage LinUCB readiness gates.
- `LinUCBBandit.load_safe()` verifies `state_checksum` and matrix shapes on startup; corrupted files trigger a warning log and fall back to a clean ridge-regularized prior.
- Backend `MlClient` enforces request timeouts and falls back to `null` / `NOT_READY` if the ML service is unreachable, preserving deterministic workflow availability.
