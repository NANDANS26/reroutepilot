# ReRoutePilot — Implemented API Reference

All endpoints return the standard JSON envelope:
- Success: `{ "success": true, "data": ..., "meta": { "requestId", "timestamp" } }`
- Error: `{ "success": false, "error": { "code", "message" }, "meta": { "requestId", "timestamp" } }`

## 1. Health & Readiness

| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Liveness check (`200 OK`, uptime, environment). |
| `GET` | `/api/ready` | Public | Dependency readiness check (`SELECT 1` on PostgreSQL -> `200`, or `503 READINESS_FAILED` without leaking DB URLs). |

## 2. Customer Web Chat (`/api/chat/*`)

- **Auth**: Scoped HMAC-SHA256 Bearer token (`CHAT_TOKEN_SECRET`), delivered to the browser via `#c=<conversationId>&t=<token>` fragment bootstrap, scrubbed immediately via `history.replaceState`.
- `POST /api/chat/demo/sessions` *(only when `DEMO_MODE_ENABLED=true`, forbidden in prod)*: Creates an isolated synthetic demo session (`scenario`, `language`) and returns `{ view, accessToken }`.
- `GET /api/chat/conversations/:conversationId`: Loads persisted conversation view, safe shipment summary, and structured workflow state.
- `POST /api/chat/conversations/:conversationId/messages`: Validates `{ message, clientMessageId }` (idempotent on `clientMessageId`), runs `NdrRescueWorkflowEngine`, returns updated `{ view }`.
- `POST /api/chat/conversations/:conversationId/takeover`: Requests human assistance (`HumanTakeoverService`), pauses AI automation, returns updated `{ view }`.

## 3. Operations Console (`/api/ops/*`)

- **Auth**: `Authorization: Bearer <opsToken>` issued by `POST /api/ops/login`. **Dev login (`OPS_ACCESS_CODE`) fails closed in `NODE_ENV=production`.** Brand scope (`allowedBrandIds`) is always bound server-side.
- `POST /api/ops/login`: Authenticates operator in dev mode; returns `{ token, operator }`.
- `GET /api/ops/brands`, `GET /api/ops/overview`: Authorized brand list & overview KPIs.
- `GET /api/ops/analytics`: Server-side aggregated KPIs, IST date-range filters, breakdowns, `null` when evidence is unavailable.
- `GET /api/ops/shipments`, `GET /api/ops/shipments/:shipmentId`, `GET /api/ops/shipments/:shipmentId/timeline`
- `GET /api/ops/conversations`, `GET /api/ops/conversations/:conversationId`
- `GET /api/ops/takeovers`, `POST /api/ops/takeovers/:takeoverId/assign`, `POST /api/ops/takeovers/:takeoverId/resolve`, `POST /api/ops/conversations/:conversationId/resume-automation`
- `GET /api/ops/timeline`
- `GET /api/ops/brand-configs`, `GET /api/ops/brand-configs/:brandId`, `PUT /api/ops/brand-configs/:brandId` (versioned update + audit log)

## 4. Evaluation Harness (`/api/ops/eval/*`)

- **Auth**: `requireOpsAuth` + global operator scope (`allowedBrandIds.includes("*")`); brand-scoped operators receive `403 EVAL_FORBIDDEN`.
- `GET /api/ops/eval/runs`: Lists recent `EvaluationRun` summaries.
- `GET /api/ops/eval/runs/:runId`: Returns full run summary + per-case `EvaluationResult` records.
- `POST /api/ops/eval/runs`: Rate-limited execution of `runEvaluationHarness({ name?, limit?, useLiveGemini? })` persisted to `EvaluationRun`/`EvaluationResult`.

## 5. Internal Operations (`/api/internal/*`)

- **Auth**: `Authorization: Bearer <INTERNAL_API_TOKEN>` (`timingSafeEqual`; `503` if unconfigured).
- Endpoints for internal takeover request/assign/resolve/resume and reminder cancellation.
