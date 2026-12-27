# Phase 10 — Operations Console, Shipment Monitoring & Human Operations Dashboard

## 1. Architecture Overview

The Operations Console (`apps/backend/src/modules/ops/` and `apps/frontend/src/pages/OperationsConsolePage.tsx`) provides internal delivery operations teams with real-time visibility into NDR shipments, customer conversations, TMS write-back operations, human takeovers, and persisted shipment timelines.

All metrics, lists, and mutations are backed by `OpsService` and `PrismaOpsRepository` (with takeover mutations delegated to the existing `HumanTakeoverService`). No business logic or TMS integration is duplicated.

---

## 2. Frontend Routes & Components

- **Route**: `/ops` in `apps/frontend/src/App.tsx` renders `OperationsConsolePage` (`/` continues to serve `CustomerChatPage`).
- **Views**:
  - `OpsOverviewView`: KPI cards and explicit metric definitions. Distinguishes `Reattempts Scheduled` from `Physically Delivered` and displays `"Delivery rate unavailable"` when `verifiedDeliveryRatePercent === null`.
  - `OpsShipmentsView`: Server-side paginated shipment table with search (AWB / external reference), NDR reason, shipment status, conversation status, brand filter, and click-through `Shipment Detail` panel (NDR events, TMS operations, and chronological timeline).
  - `OpsConversationsView`: Conversation list and message history viewer showing language, `AI Paused`, and `Opted Out` indicators without raw LLM prompts or confidence scores.
  - `OpsTakeoversView`: Human takeover queue with `Assign to Me`, `Resolve Takeover` (with confirmation dialog and resolution notes), AI-paused warning, and explicit `Resume AI Automation` confirmation dialog.
  - `OpsTimelineView`: Global chronological `ShipmentTimeline` feed.

---

## 3. Backend API Contracts (`/api/ops/*`)

Mounted at `/api/ops` in `apps/backend/src/app.ts` (`createOpsRouter`):

- `POST /api/ops/auth/login` — Development/demo login only; issues an HMAC-SHA256 operator session token (`OPS_AUTH_SECRET`, `isDevSession: true`). **Always fails closed in production (`503 OPS_PRODUCTION_AUTH_REQUIRED`), even if `OPS_AUTH_SECRET` and `OPS_ACCESS_CODE` are both configured.**
- `GET /api/ops/auth/me` — Returns authenticated operator identity and `allowedBrandIds`.
- `GET /api/ops/brands` — Lists active brands within the operator's authorized scope.
- `GET /api/ops/overview` — Returns `OpsOverviewMetrics` (unique-shipment counts).
- `GET /api/ops/analytics` — Returns `OpsAnalyticsResult` with server-side IST date-range (`dateFrom`, `dateTo`), `brandId`, `reasonCode`, `shipmentStatus`, `conversationStatus`, and `operationStatus` filtering.
- `GET /api/ops/brand-configs`, `GET /api/ops/brand-configs/:brandId`, `PUT /api/ops/brand-configs/:brandId` — Read and versioned update of per-brand configuration (`communicationTone`, `supportedLanguages`, `allowedActions`, `maxReminders`) with optimistic concurrency (`expectedVersion`) and `BrandConfigAudit` persistence.
- `GET /api/ops/shipments` — Server-side paginated, filtered, sorted shipment list.
- `GET /api/ops/shipments/:shipmentId` — Detailed shipment view with masked phone (`****1234`), NDRs, operations, conversation, takeovers, and sanitized timeline.
- `GET /api/ops/shipments/:shipmentId/timeline` — Chronological `ShipmentTimeline` events for a shipment.
- `GET /api/ops/conversations` & `GET /api/ops/conversations/:conversationId` — Paginated conversation list and message history.
- `GET /api/ops/takeovers` — Paginated human takeover queue.
- `POST /api/ops/takeovers/:takeoverId/assign` — Assigns takeover (`IN_PROGRESS`).
- `POST /api/ops/takeovers/:takeoverId/resolve` — Marks takeover `RESOLVED` or `CLOSED` while keeping `isAiPaused = true`.
- `POST /api/ops/conversations/:conversationId/resume` — Explicitly resumes AI automation after takeover resolution.
- `GET /api/ops/timeline` — Paginated global `ShipmentTimeline` feed.

---

## 4. Authentication, Tenant Isolation & Privacy

- **Development/Demo Authentication Only**: The current `POST /api/ops/auth/login` flow (shared `OPS_ACCESS_CODE` or optional `operatorDirectory` dev credentials) is **strictly for local development and demo use** (`isDevSession: true`).
- **Fail-Closed Production Policy**: In `NODE_ENV=production`, `POST /api/ops/auth/login` **always fails closed** (`503 OPS_PRODUCTION_AUTH_REQUIRED`), even if `OPS_ACCESS_CODE` and `OPS_AUTH_SECRET` are configured. `requireOpsAuth` also rejects any token with `isDevSession: true` in production (`403 DEV_SESSION_FORBIDDEN`).
- **Trusted Server-Side Brand Scope**: Clients cannot supply or expand `allowedBrandIds` (attempts in `/auth/login` are rejected with `400 CLIENT_BRAND_SCOPE_FORBIDDEN`). Brand permissions are assigned server-side from `operatorDirectory` (or dev config) and re-verified on every request in `requireOpsAuth`.
- **Token Security**: Operator session tokens are signed with HMAC-SHA256 (`OPS_AUTH_SECRET`), verified via `timingSafeEqual` with expiration enforcement, kept in React memory only (never `localStorage`/`sessionStorage`), and sent exclusively via `Authorization: Bearer <token>`. `INTERNAL_API_TOKEN` is never exposed to frontend code or `VITE_*` variables.
- **Tenant Isolation**: `resolveAuthorizedBrandScope` enforces the operator's server-verified `allowedBrandIds` on every read and mutation. Cross-brand requests return `403 BRAND_ACCESS_DENIED` or `404`.
- **Privacy**: Phone numbers are masked (`****1234`), raw LLM prompts/confidence scores are omitted, timeline metadata passes through `sanitizeMetadata`, and operators cannot bypass `CustomerOptOut` suppression.
- **Rate Limiting**: Login and takeover assign/resolve/resume mutations are rate-limited per IP + operator.

---

## 5. Authoritative KPI Definitions

- `totalNdrShipments`: Unique shipments with at least 1 `NdrEvent`.
- `customersContacted`: Unique NDR shipments with at least 1 outbound `AI_AGENT` or `SYSTEM` message whose persisted `deliveryStatus` is `DELIVERED` or `READ`.
  - Message lifecycle distinction (`MessageDeliveryStatus`):
    - `PENDING`: Message created/queued locally, not yet accepted or delivered.
    - `SENT`: Accepted by provider or persisted as sent, without confirmed customer delivery receipt.
    - `DELIVERED` / `READ`: Persisted successful delivery/read confirmation.
    - `FAILED` / `SUPPRESSED`: Delivery failed or suppressed.
  - Limitation: If an external messaging provider only reports `SENT` acceptance without delivery webhooks/receipts, `customersContacted` remains conservative (`0`) rather than overstating delivery.
- `resolvedConversations`: Unique conversations in `RESOLVED` or `CLOSED` status.
- `reattemptsScheduled`: Unique shipments in `REATTEMPT_SCHEDULED` status (not equated with physical delivery).
- `physicallyDelivered`: Unique shipments in `DELIVERED` status.
- `verifiedActionRatePercent`: `(reattemptsScheduled + addressUpdated + prepaidSwitched) / totalNdrShipments * 100`.
- `verifiedDeliveryRatePercent`:
  - Returns `null` when `totalNdrShipments === 0` or when delivery-status evidence is unavailable.
  - Returns `0` when delivery-status evidence is available, `totalNdrShipments > 0`, and `physicallyDelivered === 0`.
  - Returns `physicallyDelivered / totalNdrShipments * 100` when `physicallyDelivered > 0`.

---

## 6. Known Limitations & Production Requirements

1. **Production Auth Not Yet Implemented**: A real enterprise SSO/OIDC identity provider and database-backed operator RBAC role/brand-assignment system are **not yet implemented**. Production login intentionally fails closed until an identity provider is integrated.
2. **Database Connectivity**: When `DATABASE_URL` is unset (e.g., local offline dev), `/api/ops/*` data routes return `503 OPS_SERVICE_UNAVAILABLE` rather than fabricating metrics.
3. **Live DB Verification**: `PrismaOpsRepository` queries are typechecked and aligned with `schema.prisma`, but live PostgreSQL execution remains unverified while the local PostgreSQL service is stopped.
