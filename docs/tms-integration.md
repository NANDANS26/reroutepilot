# TMS Integration & Reliability Engine

This document describes the Phase 03 TMS integration layer implemented under [`apps/backend/src/modules/tms/`](../apps/backend/src/modules/tms/).

## 1. Live Sandbox Inspection & Verified Endpoints

Source inspected on 2026-12-22: `https://d2fx6o52qv8n2b.cloudfront.net/` (`HTTP 200`, `text/plain; charset=utf-8`).

| Method | Path | Request / Query | Purpose | Verified |
| --- | --- | --- | --- | --- |
| `POST` | `/v1/sandbox/tenants` | `{"name"}` | Provision sandbox tenant key | Documented on `/` |
| `GET` | `/v1/ndr` | `?status=open\|closed&page=1&per_page=50` (optional `&awb=`) | List NDR events (`next_page: null` at end) | Documented on `/`; unauth `401` verified live |
| `GET` | `/v1/shipments/{awb}` | — | Retrieve shipment, status, and timeline | Documented on `/` |
| `POST` | `/v1/shipments/{awb}/reattempt` | `{"date":"YYYY-MM-DD","slot":"morning\|afternoon\|evening","note"}` | Schedule reattempt (`Idempotency-Key` accepted) | Documented on `/` |
| `POST` | `/v1/shipments/{awb}/address` | `{"line1","landmark","city","pincode"}` | Update delivery address (`Idempotency-Key` accepted) | Documented on `/` |
| `POST` | `/v1/shipments/{awb}/payment-mode` | `{"mode":"prepaid"}` | Switch COD shipment to prepaid (`Idempotency-Key` accepted) | Documented on `/` |
| `POST` | `/v1/shipments/{awb}/rto` | `{"reason"}` | Confirm RTO (`Idempotency-Key` accepted) | Documented on `/` |
| `POST` | `/v1/shipments/{awb}/opt-out` | `{}` | Record opt-out (`Idempotency-Key` accepted) | Documented on `/` |
| `GET` | `/v1/pincodes/{pincode}` | — | Check pincode serviceability | Documented on `/` |
| `POST` | `/v1/webhooks` | `{"url"}` | Register webhook for `ndr.created` events | Documented on `/` |
| `POST` | `/v1/sandbox/ndr` | `{"reason_code","language","customer_name"}` | Create synthetic NDR for testing | Documented on `/` |

Live unauthenticated error response verified (`GET /v1/ndr` without Bearer key):
- Status: `401` (`application/json`)
- Body: `{"error":{"code":"UNAUTHORIZED","message":"Missing or invalid API key"}}`

### Unverified / Not Documented on `/`
- Exact HTTP status codes for `POST` write operations (`200` vs `201`).
- Exact behavior when an `Idempotency-Key` is replayed (cached success vs `409 Conflict`).
- Exact JSON field names inside `GET /v1/shipments/{awb}` `timeline` entries and `GET /v1/pincodes/{pincode}` responses.
- Whether a dedicated operation-status lookup endpoint exists (none is documented; reconciliation uses `GET /v1/shipments/{awb}`).
- Whether any additional rate-limit headers beyond `Retry-After` are returned.

## 2. Module Architecture

| File | Responsibility |
| --- | --- |
| `tms.types.ts` | Shared types for config, pagination, shipments, NDR records, write payloads, operation records, and reconciliation evidence. |
| `tms.errors.ts` | Typed `TmsError` hierarchy extending `AppError`, HTTP error mapping, `Retry-After` parsing, and secret-safe message sanitization. |
| `tms.auth.ts` | Per-tenant Bearer auth header builder, credential validation, and SHA-256 non-reversible rate-limit bucket fingerprinting. |
| `tms.rateLimiter.ts` | `TmsRateLimiterInterface` + single-process `InMemoryTmsRateLimiter` (30 req/min/key default, even spacing, `Retry-After` cooldown). |
| `tms.retry.ts` | Centralized `TmsRetryPolicy` with exponential backoff, jitter, `Retry-After` support, and ambiguous-write protection. |
| `tms.pagination.ts` | `fetchAllPages` helper and `parseNdrPagePayload` with empty-page, malformed-metadata, loop, and `maxPages` guards. |
| `tms.client.ts` | `TmsClient` using built-in `fetch` + `AbortController` timeouts, correlation IDs (`X-Request-Id`), safe Pino logging, and typed methods for documented endpoints. |
| `tms.idempotency.ts` | Deterministic `generateIdempotencyKey`, `TmsOperationStore`, `PrismaTmsOperationStore` (`ShipmentOperation`), and `TmsIdempotencyService`. |
| `tms.reconciliation.ts` | `evaluateReconciliationEvidence` and `TmsReconciliationService` using `GET /v1/shipments/{awb}`. |

## 3. Authentication & Security

- Every request requires explicit per-tenant credentials (`{ tenantKeyId, apiKey }`).
- Sent as `Authorization: Bearer <apiKey>`.
- Raw API keys, Authorization headers, request/response bodies, phones, and addresses are **never** logged.
- `deriveTenantBucketId()` hashes the key with SHA-256 and keeps only a short prefix for in-memory rate-limit bucketing.
- `sanitizeTmsMessage()` redacts `Bearer ...` and `api_key=/token=/secret=` patterns before error propagation.

## 4. Rate Limiting

- Default: **30 requests per minute per key** (matching sandbox documentation).
- Implementation: `InMemoryTmsRateLimiter` paces requests evenly (`60_000 / rateLimitPerMinute` = 2000ms at 30/min) and queues concurrent callers per key via an async promise chain.
- Respects `Retry-After` header on HTTP `429` by applying a bucket cooldown.
- **Limitation:** Single-process in-memory only. Multi-instance deployments must provide a distributed implementation of `TmsRateLimiterInterface` (e.g., Redis).

## 5. Pagination

- Follows the documented contract: `GET /v1/ndr?status=open|closed&page=<n>&per_page=50`, stopping when `next_page` is `null`.
- Detects empty pages, malformed `next_page` metadata, repeated page loops, and `maxPages` limits.
- Preserves items already retrieved if a subsequent page fails (`completed: false`, `items: [...]`, `error`).

## 6. Retry & Backoff Strategy

- Retries: HTTP `500`, `502`, `503`, `504`, `429` (`Retry-After`), `TmsNetworkError`, and eligible `TmsTimeoutError`.
- Never retries: HTTP `400`, `401`, `403`, `404`, `422`, or non-TMS errors.
- Exponential backoff with configurable `baseDelayMs`, `maxDelayMs`, and jitter (`±25%` default).
- **Write safety:** Ambiguous failures on `POST` writes (timeouts, network drops, `500`/`502`/`504`) set `outcomeUnknown = true` and are **not** blindly retried by default.

## 7. Idempotency & Lost-Response Reconciliation

1. `generateIdempotencyKey()` builds a deterministic SHA-256-derived key from `(brandId, shipmentId, ndrEventId, operationType, logicalActionId)`.
2. `TmsIdempotencyService.execute()` persists `ShipmentOperation` as `PENDING` before dispatching the HTTP request.
3. `claimForExecution()` atomically transitions `PENDING → IN_PROGRESS` via `updateMany` so concurrent workers cannot double-dispatch.
4. Replays of `SUCCEEDED`, `IN_PROGRESS`, or `UNKNOWN` operations return immediately without re-calling the TMS.
5. On ambiguous failures, the operation moves to `UNKNOWN` (never blindly `FAILED`).
6. `TmsReconciliationService.reconcileUnknownOperation()` reads `GET /v1/shipments/{awb}` and marks `SUCCEEDED` **only** when concrete matching evidence exists; otherwise preserves `UNKNOWN` for later human review.

## 8. Error Handling & Observability

All errors extend `AppError`:
- `TmsAuthenticationError` (`401`)
- `TmsAuthorizationError` (`403`)
- `TmsValidationError` (`400`/`422`)
- `TmsNotFoundError` (`404`)
- `TmsRateLimitError` (`429`)
- `TmsNetworkError` (`503`)
- `TmsTimeoutError` (`504`)
- `TmsServerError` (`5xx`)
- `UnknownTmsError`

Structured Pino log fields per attempt: `correlationId`, `operation`, `tenantKeyId`, `statusCode`, `attempt`, `durationMs`, `retryDecision`, `finalState`.

## 9. Testing & Known Limitations

- Reliability tests in [`apps/backend/tests/tms.test.ts`](../apps/backend/tests/tms.test.ts) use mocked `fetch` responses and an in-memory operation store (zero destructive sandbox calls).
- `PrismaTmsOperationStore` is type-checked against Prisma Client `v6.19.3`, but live PostgreSQL execution has not yet been run because the local `postgresql-x64-18` service is stopped and no `.env` is configured.
- Authenticated live TMS sandbox calls were not executed in Phase 03 (no tenant API key provisioned in `.env` yet).
