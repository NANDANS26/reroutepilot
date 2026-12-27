# ReRoutePilot — Frontend API Integration

All frontend API calls go through `apps/frontend/src/services/api.ts`, `chatApi.ts`, and `opsApi.ts`. No backend endpoints were fabricated or bypassed.

## Customer, Demo & Playground APIs (`chatApi.ts`)

- `POST /api/chat/demo/sessions` — Create synthetic demo/playground session
- `GET /api/chat/demo/conversations/:id/journey` — Load persistent 7-stage demo journey state
- `POST /api/chat/demo/conversations/:id/failure-simulation` — Set isolated TMS failure simulation mode
- `POST /api/chat/demo/conversations/:id/reset` — Reset synthetic demo conversation
- `GET /api/chat/conversations/:id` — Load customer chat view (`Authorization: Bearer <token>`)
- `POST /api/chat/conversations/:id/messages` — Submit customer message with `clientMessageId`
- `POST /api/chat/conversations/:id/human-takeover` — Escalate conversation to human operator

## Operations Console APIs (`opsApi.ts`)

- `POST /api/ops/auth/login` — Authenticate operator session (in-memory bearer token)
- `GET /api/ops/brands` — List authorized brands for operator scope
- `GET /api/ops/overview` — Operations overview KPIs
- `GET /api/ops/shipments` — Paginated, filtered, sorted shipment / NDR list (also powers Global AWB Search & `/ops/shipments/:awb` resolution)
- `GET /api/ops/shipments/:shipmentId` — Full shipment detail, NDRs, operations, conversation, takeovers, and timeline
- `GET /api/ops/conversations` & `GET /api/ops/conversations/:conversationId` — Conversation list & detail
- `POST /api/ops/conversations/:conversationId/resume` — Explicitly resume AI automation
- `GET /api/ops/takeovers` — Paginated takeover queue
- `POST /api/ops/takeovers/:takeoverId/assign` & `POST /api/ops/takeovers/:takeoverId/resolve` — Operator assignment & resolution
- `GET /api/ops/timeline` — Recent shipment timeline events
- `GET /api/ops/analytics` — Verified operational analytics with IST date filtering
- `GET /api/ops/intelligence/overview` & `GET /api/ops/intelligence/diagnostics` — Model readiness, decision explainability log, and ML service reachability
- `GET /api/ops/brand-configs`, `GET /api/ops/brand-configs/:brandId`, `PUT /api/ops/brand-configs/:brandId` — Versioned brand configuration & audit history
- `GET /api/ops/eval/runs`, `GET /api/ops/eval/runs/:runId`, `POST /api/ops/eval/runs` — Synthetic evaluation harness
