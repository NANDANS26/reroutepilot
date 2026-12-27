# NDR Synchronization & Shipment Management

This document describes the Phase 04 NDR synchronization layer implemented under [`apps/backend/src/modules/ndr/`](../apps/backend/src/modules/ndr/).

## 1. Synchronization Architecture

`NdrSyncService.syncTenantNdrs()` orchestrates tenant-scoped NDR ingestion without bypassing the Phase 03 `TmsClient`:

1. **Brand validation:** Verifies the target `Brand` exists and `isActive === true`.
2. **TMS retrieval:** Calls `TmsClient.listAllNdrs()` (`GET /v1/ndr?status=open|closed&page=<n>&per_page=50`), reusing rate limiting, retries, correlation IDs, and `next_page` pagination.
3. **Runtime validation & normalization:** Validates each record via Zod (`rawTmsNdrSchema`) and `normalizeTmsNdrRecord()`.
4. **Transactional persistence:** Calls `PrismaNdrSyncRepository.persistNormalizedNdr()` inside `prisma.$transaction(...)`.
5. **Partial failure isolation:** Invalid or failing records are captured in sanitized `errors[]` without discarding valid records in the same batch.
6. **Structured result:** Returns `NdrSyncResult` with `COMPLETE`, `PARTIAL`, or `FAILED` status.

## 2. TMS Data Mapping

### Customer Mapping (`customers`)
- Scoped by `UNIQUE (brand_id, phone_hash)`.
- Phone numbers are normalized to digits and hashed using keyed **HMAC-SHA256** (`computePhoneHash` with `PHONE_HASH_SECRET`, never plain SHA-256).
- When a customer phone is missing, a deterministic non-phone sentinel HMAC (`missing_phone:<externalRef|awb:ndrId>`) is used so no fake phone number is invented and `phoneLast4` stays `null`.
- Raw `customers.phone` is left `null` during routine NDR sync; raw PII is never logged or placed in `sourceMetadata`.

### Shipment Mapping (`shipments`)
- Identity: `UNIQUE (tenant_key_id, awb)`, linked to `Customer(id, brand_id)`.
- **TMS-authoritative fields:** `paymentMode`, `codAmount`, `itemsSummary`, and non-empty incoming address fields (`addressLine1`, `addressLine2`, `landmark`, `city`, `state`, `pincode`).
- **Locally preserved fields:** Existing shipment address fields are preserved if incoming TMS values are missing/null. Local workflow statuses (`REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, `PREPAID_SWITCHED`, `DELIVERED`, `RTO_INITIATED`, `RTO_CONFIRMED`, `OPTED_OUT`, `HANDED_OVER`) are **never** overwritten by routine NDR polling; only `ACTIVE → NDR_OPEN` transitions automatically.

### NDR Event Mapping (`ndr_events`)
- Identity: `UNIQUE (tenant_key_id, external_ndr_id)`.
- Known `reason_code` values map to `NdrReasonCode`; unknown non-empty codes map to `NdrReasonCode.OTHER` while preserving `raw_reason_code`.
- Multiple NDR events for the same shipment are supported (`shipment_id` + `attempt_no`).
- **Older-event protection:** If `incoming.attemptedAt < existing.attemptedAt`, the update is skipped (`UNCHANGED`).

## 3. Deduplication & Transaction Strategy

- Deduplication relies on PostgreSQL unique constraints (`(tenant_key_id, external_ndr_id)`, `(tenant_key_id, awb)`, `(brand_id, phone_hash)`), not in-memory sets.
- Each record executes inside `prisma.$transaction` so customer, shipment, NDR event, and timeline entries commit atomically.
- Concurrent duplicate insertion races (`P2002`) are caught once and re-executed cleanly against the committed row.

## 4. Tenant & Brand Isolation

- Synchronization always runs within an explicit `{ tenantKeyId, brandId }` context.
- Incoming `brand` strings in TMS payloads are cross-checked against `expectedBrandCode` (`BRAND_MISMATCH` if conflicting) and are never trusted alone for authorization.
- Cross-brand shipment collisions (`existingShipment.brandId !== brandId`) and cross-shipment NDR collisions (`existingNdr.shipmentId !== shipment.id`) are rejected with `NdrIntegrityError` and enforced at the DB level by Phase 02 composite foreign keys.

## 5. Timeline Behavior (`shipment_timeline`)

Records meaningful lifecycle events only:
- `SHIPMENT_CREATED`
- `SHIPMENT_UPDATED`
- `NDR_DETECTED`
- `NDR_UPDATED`
- `NDR_CLOSED`

Repeated unchanged polling cycles return `UNCHANGED` and do **not** emit duplicate timeline rows.

## 6. Partial Failure Behavior

- Retrieval failure before any records are fetched → `status: "FAILED"`.
- Later-page retrieval failure after prior pages succeeded → preserves valid records from earlier pages and returns `status: "PARTIAL"`.
- Mixed valid + invalid/failed records in a page → valid records commit; result is `status: "PARTIAL"` with sanitized error details.
- All records invalid/failed → `status: "FAILED"`.

## 7. Known Limitations

- `PrismaNdrSyncRepository` is type-checked against Prisma Client `v6.19.3`, while automated tests in [`apps/backend/tests/ndr.test.ts`](../apps/backend/tests/ndr.test.ts) use `InMemoryNdrSyncRepository` and mocked `fetch` responses because local PostgreSQL (`postgresql-x64-18`) is stopped and no `.env` is configured.
- Background polling schedule/worker execution is deferred to Phase 08.
