# ReRoutePilot — API Reference

## 1. Health & Readiness
- `GET /health` — Backend liveness.
- `GET /api/health/ready` — Backend + PostgreSQL readiness check.
- `GET http://127.0.0.1:8000/health` — Python ML service liveness.
- `GET http://127.0.0.1:8000/ready` — Python ML artifact readiness.
- `GET http://127.0.0.1:8000/diagnostics/readiness` — Three-dimension ML readiness (`readiness_v2`: `simulation_status`, `deployment_engineering_status`, `operational_promotion_status`).

## 2. Customer Chat & Demo Endpoints
- `POST /api/chat/demo/sessions` — Create a synthetic demo shipment + conversation (`{ scenario, language }`). Returns scoped bearer `accessToken`.
- `GET /api/chat/conversations/:id` — Fetch conversation & shipment snapshot (Bearer scoped token).
- `POST /api/chat/conversations/:id/messages` — Submit customer message; runs AgentOrchestrator + NdrRescueWorkflowEngine + TMS adapter.
- `POST /api/chat/conversations/:id/takeover` — Request human takeover and pause AI.
- `POST /api/chat/demo/sessions/:id/reset` — Reset demo conversation.
- `POST /api/chat/demo/recovery-predict` — Simulation recovery probability inference.
- `GET /api/chat/demo/bandit/state`, `POST /api/chat/demo/bandit/step`, `POST /api/chat/demo/bandit/batch` — Simulation LinUCB controls.

## 3. Operations Console (`/api/ops/*`, Operator Bearer Auth)
- `POST /api/ops/auth/login`, `POST /api/ops/auth/logout`, `GET /api/ops/auth/me`
- `GET /api/ops/overview` — Brand-scoped operational KPIs (`METRIC_DEFINITIONS`).
- `GET /api/ops/analytics` — Unique-shipment analytics, distributions, rates, and durations.
- `GET /api/ops/shipments`, `GET /api/ops/shipments/:awb`, `GET /api/ops/ndr`
- `GET /api/ops/conversations`, `GET /api/ops/conversations/:id`
- `GET /api/ops/takeovers`, `POST /api/ops/takeovers/:id/resolve`, `POST /api/ops/takeovers/:id/resume`
- `GET /api/ops/intelligence/overview`, `GET /api/ops/intelligence/research`
- `POST /api/ops/intelligence/recovery/predict`, `POST /api/ops/intelligence/simulation/run`
- `GET /api/ops/intelligence/bandit/state`, `POST /api/ops/intelligence/bandit/step`, `POST /api/ops/intelligence/bandit/batch`
- `POST /api/ops/intelligence/outcomes/sync`, `POST /api/ops/intelligence/outcomes/import`
- `GET /api/ops/settings/brands`, `PUT /api/ops/settings/brands/:brandId`
- `GET /api/ops/eval/runs`, `GET /api/ops/eval/runs/:id`, `POST /api/ops/eval/runs`

## 4. Evaluation Harness & Webhook Endpoints
- `POST /api/eval/conversations` — Assignment evaluation conversation bootstrap (`{ awb, tms_api_key }` -> `201 { conversation_id, messages: [{ text }] }`; gated by `EVAL_ENDPOINTS_ENABLED`). Fetches/syncs the AWB from TMS if not yet in PostgreSQL and starts the real `NdrRescueWorkflowEngine`.
- `POST /api/eval/conversations/:id/messages` — Submit evaluation customer turn (`{ text }` -> `200 { messages: [{ text }] }`; serialized per conversation). Executes `AgentOrchestrator`, `PolicyService`, and idempotent TMS write-back before returning.
- `GET /api/ops/eval/runs`, `GET /api/ops/eval/runs/:id`, `POST /api/ops/eval/runs` — Batch evaluation harness runs against the 300-case pilot-pack benchmark.
- `POST /api/webhooks/carrier/outcomes` — HMAC-SHA256 + timestamp replay-protected carrier outcome ingestion (`shipment.delivered`, `shipment.rto_completed`).
