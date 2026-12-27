# ReRoutePilot — TMS Integration & Reliability

- **Base URL**: `https://d2fx6o52qv8n2b.cloudfront.net` (`TMS_BASE_URL`).
- **Authentication**: Per-tenant `Authorization: Bearer <apiKey>` (`TMS_API_KEY` for pilot tenant). Credentials are never logged.
- **Verified Sandbox Endpoints**:
  - `POST /v1/sandbox/tenants` (`{"name"}`) -> `201` (`tenant_id`, `api_key`, `ndr_events`)
  - `POST /v1/sandbox/ndr` (`{"reason_code","language","customer_name"}`) -> `201` (synthetic NDR)
  - `GET /v1/ndr?status=open|closed&page=1&per_page=50` -> paginated (`next_page: null` at end)
  - `GET /v1/shipments/{awb}` -> shipment status, `next_attempt`, `address`, `payment_mode`, `timeline`
  - `GET /v1/pincodes/{pincode}` -> serviceability check
  - `POST /v1/shipments/{awb}/reattempt`, `/address`, `/payment-mode`, `/rto`, `/opt-out` (accept `Idempotency-Key`)
- **Rate Limiting**: `InMemoryTmsRateLimiter` enforces `30 req/min` per key (`2000ms` pacing) and honors `429 Retry-After`. *(Single-process only; multi-replica deployments require a distributed `TmsRateLimiterInterface`.)*
- **Retries & Idempotency**: Retries `429`/`5xx`/network errors with exponential backoff + jitter; **never** blind-retries ambiguous `POST` writes. `TmsIdempotencyService` atomically claims `PENDING -> IN_PROGRESS` in `ShipmentOperation` and marks ambiguous timeouts as `UNKNOWN`.
- **Reconciliation**: `TmsReconciliationService.reconcileUnknownOperation()` inspects `GET /v1/shipments/{awb}` and transitions `UNKNOWN -> SUCCEEDED` **only** when fresh timeline/operation-specific evidence confirms causality; otherwise preserves `UNKNOWN`.
