# ML API Reference

## Python FastAPI Service (`http://127.0.0.1:8000`)
- `GET /health` — Service liveness and UTC timestamp.
- `GET /ready` — Readiness probe (`503` if NDR/Intent artifacts missing).
- `GET /diagnostics/readiness` — Full readiness report including `recovery_prediction_stages` (7 stages) and `decision_bandit_stages` (9 stages).
- `POST /predict/ndr` — Classifies NDR reason (`predicted_reason`, `probabilities`, `confidence`).
- `POST /predict/customer-intent` — Classifies multilingual customer message intent (`predicted_intent`, `score`, `requires_clarification`).
- `POST /predict/recovery` — Operational recovery predictor (enforces `>= 200` verified `OBSERVED` outcomes; returns safe `NOT_READY` fallback when unmet).
- `POST /predict/recovery/simulate` — Simulation-trained recovery inference (`predicted_outcome`, `delivery_probability`, `rto_probability`, `model_version`, `feature_schema_version`, `artifact_checksum`, `calibration_method`, `latency_ms`, `uncertainty_note`, `provenance: "SIMULATED"`).
- `POST /recommend/decision` — Shadow-mode LinUCB scoring over policy-eligible actions (`NOT_READY` until `>= 100` `OBSERVED` pairs).
- `GET /bandit/simulate/state`, `POST /bandit/simulate/step`, `POST /bandit/simulate/batch` — Simulation LinUCB state inspection and updates (`linucb_sim_state.json`).
- `POST /simulation/run` — Executes the 12-step end-to-end simulation across 11 scenarios (`n_scenarios`, `seed`).
- `POST /schedule/recommend` — Deterministic slot feasibility & preference ranking.

## Backend Proxy Endpoints (`/api/ops/intelligence/*`, authenticated)
- `GET /api/ops/intelligence/overview`
- `GET /api/ops/intelligence/research`
- `POST /api/ops/intelligence/recovery/predict`
- `GET /api/ops/intelligence/bandit/state`, `POST /api/ops/intelligence/bandit/step`, `POST /api/ops/intelligence/bandit/batch`
- `POST /api/ops/intelligence/simulation/run`
- `POST /api/ops/intelligence/outcomes/sync`, `POST /api/ops/intelligence/outcomes/import`
- `POST /api/webhooks/carrier/outcomes` (HMAC-SHA256 + replay window)
