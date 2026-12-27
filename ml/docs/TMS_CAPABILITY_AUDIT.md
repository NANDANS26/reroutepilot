# ReRoutePilot — TMS Capability Audit (`https://d2fx6o52qv8n2b.cloudfront.net`)

**Audit Date:** 2026-12-24  
**Scope:** Read-only investigation of TMS sandbox APIs, live data, and Phase 4–7 outcome/decision/intelligence wiring. No application code, schemas, migrations, or TMS records were modified.

---

## 1. Executive Summary

- **Is the TMS sandbox read-only or writable?** **Writable** for NDR rescue operations (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`, `webhooks`, `sandbox/ndr`, `sandbox/tenants`), **not** read-only.
- **Can it provide verified physical delivery (`DELIVERED`) outcomes?** **No.** Neither the documented API (`GET /`) nor live inspection of all `closed` (`1` record) and `open` (`100` records) NDRs exposes any physical `DELIVERED` event or courier delivery completion endpoint.
- **Can it provide verified `RTO` outcomes?** **Partially (workflow-initiated only).** `POST /v1/shipments/{awb}/rto` initiates/confirms an RTO request in the sandbox, but no `RTO` records were present in the sampled `closed` or `open` NDRs, and there is no independent courier physical RTO-completion feed.
- **Can it provide enough data for Phase 4 or Phase 5?** **No.** Both **Phase 4 (Recovery Prediction)** and **Phase 5 (Contextual Bandit)** must remain **`NOT_READY`**.

---

## 2. Verified Endpoint Inventory

Source: `GET https://d2fx6o52qv8n2b.cloudfront.net/` (`HTTP 200`, `text/plain`, `1034` bytes) and `apps/backend/src/modules/tms/tms.client.ts`.

| Method | Path | Purpose | Request / Query Params | Observed Response Fields | Verification |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/` | Sandbox API documentation | — | Plain text endpoint spec | **VERIFIED_SUPPORTED** (`200`) |
| `GET` | `/v1/ndr` | List paginated NDRs | `status=open\|closed`, `page`, `per_page=50`, optional `awb` | `items`/`data`/`ndrs`, `next_page`, `ndr_id`, `awb`, `brand`, `reason_code`, `courier_remark`, `attempt_no`, `attempted_at`, `payment_mode`, `cod_amount`, `customer`, `address`, `items` | **VERIFIED_SUPPORTED** (`200`) |
| `GET` | `/v1/shipments/{awb}` | Retrieve shipment status & timeline | Path `awb` | `awb`, `brand`, `status`, `payment_mode`, `cod_amount`, `address`, `next_attempt`, `opted_out`, `timeline` (`at`, `event`, `detail`) | **VERIFIED_SUPPORTED** (`200`, intermittent `500`) |
| `GET` | `/v1/pincodes/{pincode}` | Check pincode serviceability | Path `pincode` | `pincode`, `valid`, `serviceable` | **VERIFIED_SUPPORTED** (`200`) |
| `POST` | `/v1/shipments/{awb}/reattempt` | Schedule delivery reattempt | `date` (IST `YYYY-MM-DD`, +0..+3d, non-Sunday), `slot` (`morning\|afternoon\|evening`), `note`; `Idempotency-Key` | Write confirmation JSON | Documented on `/`; **NOT_TESTED** (write avoided in read-only audit) |
| `POST` | `/v1/shipments/{awb}/address` | Update delivery address | `line1`, `landmark`, `city`, `pincode`; `Idempotency-Key` | Write confirmation JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/shipments/{awb}/payment-mode` | Switch COD to prepaid | `mode: "prepaid"`; `Idempotency-Key` | Write confirmation JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/shipments/{awb}/rto` | Confirm RTO | `reason`; `Idempotency-Key` | Write confirmation JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/shipments/{awb}/opt-out` | Record customer opt-out | `{}`; `Idempotency-Key` | Write confirmation JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/webhooks` | Register `ndr.created` webhook | `url` | Registration JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/sandbox/ndr` | Create synthetic NDR for testing | `reason_code`, `language`, `customer_name` | Created NDR JSON | Documented on `/`; **NOT_TESTED** |
| `POST` | `/v1/sandbox/tenants` | Provision sandbox tenant key | `name` | Tenant key JSON | Documented on `/`; **NOT_TESTED** |

*(Note: `GET /openapi.json` returned `HTTP 404`.)*

---

## 3. Read/Write Capability Matrix

| Capability | Classification | Evidence |
| --- | --- | --- |
| List NDR records (open & closed) | **VERIFIED_SUPPORTED** | `GET /v1/ndr?status=closed` (`1` item) and `status=open` (`100` items across `3` pages) returned `200`. |
| Retrieve shipment details & event history | **VERIFIED_SUPPORTED** | `GET /v1/shipments/{awb}` returned `status`, `next_attempt`, `opted_out`, and `timeline` array. |
| Check pincode serviceability | **VERIFIED_SUPPORTED** | `GET /v1/pincodes/400001` returned `{"pincode":"400001","valid":true,"serviceable":false}`. |
| Schedule reattempts / update address / switch payment / opt-out / RTO | **NOT_TESTED** (Documented) | Documented on `GET /` with `Idempotency-Key`; not invoked in this read-only audit. |
| Create synthetic NDR events | **NOT_TESTED** (Documented) | `POST /v1/sandbox/ndr` documented on `GET /`. |
| Retrieve completed physical `DELIVERED` status | **VERIFIED_UNSUPPORTED** (in sandbox data/API) | No `DELIVERED` transition endpoint, no `DELIVERED` webhook, and `0` `DELIVERED` records in `closed` (`1`) or sampled `open` (`5`) shipments. |
| Retrieve courier capacity / delivery slot availability | **NOT_DOCUMENTED** | Not present on `GET /` (`checkPincode` only returns `valid` and `serviceable`). |
| Create arbitrary shipments / record courier delivery attempts | **NOT_DOCUMENTED** | Not present on `GET /`. |
| Export historical outcome datasets | **NOT_DOCUMENTED** | No bulk export endpoint documented on `GET /`. |

---

## 4. Actual Sandbox Records Inspected (Aggregate Counts Only, Zero PII)

- **`GET /v1/ndr?status=closed&page=1&per_page=50`**: `1` item (`DLVSF1FD7A22`), `next_page: null`.
- **`GET /v1/ndr?status=open&page=1..3&per_page=50`**: `100` items across `3` pages (`50 + 50 + 0` or final page `next_page: null`), spanning `10` brands and `attempted_at` timestamps from `2026-12-18T05:43:36.928Z` to `2026-12-23T05:21:16.043Z`.
- **Sampled NDR `reason_code` distribution (`101` total: `1` closed + `100` open)**:
  - `CUSTOMER_NOT_REACHABLE`: `43`
  - `ADDRESS_ISSUE`: `19`
  - `FUTURE_DELIVERY_REQUESTED`: `18`
  - `CUSTOMER_REFUSED`: `13`
  - `COD_NOT_READY`: `8`

---

## 5. Pagination Completeness Findings

- `GET /v1/ndr?status=closed&page=1&per_page=50` completed in `1` page (`next_page: null`, `1` item).
- `GET /v1/ndr?status=open` completed in `3` pages (`100` items total, `lastNextPage: null`).
- `TmsClient.listAllNdrs` (`apps/backend/src/modules/tms/tms.pagination.ts`) uses `per_page=50`, `maxPages=100`, loop detection, and stops cleanly when `next_page` is `null`.

---

## 6. Shipment Status Distribution (Sampled via `GET /v1/shipments/{awb}`)

Of `6` shipments inspected (`1` closed NDR + `5` open NDRs):
- `DLVSF1FD7A22` (closed NDR): `HTTP 200`, `status: REATTEMPT_SCHEDULED`, `next_attempt: {"date":"2026-12-24","slot":"morning"}`, `timeline`: `DELIVERY_FAILED` (`2026-12-23T05:21:16.043Z`), `REATTEMPT_SCHEDULED` (`2026-12-23T05:21:19.991Z`).
- `DLVC98A100000`, `DLVC98A100001`, `DLVC98A100003`, `DLVC98A100004`: `HTTP 200`, `status: NDR`, `timeline`: `[DELIVERY_FAILED]`.
- `DLVC98A100002`: `HTTP 500` (transient sandbox server error, consistent with `GET /` warning: *"The service is flaky; retry 5xx"*).

---

## 7. Verified Physical Delivery & RTO Availability

- **Physical `DELIVERED`**: `0` records. The single `closed` NDR (`DLVSF1FD7A22`) is in `REATTEMPT_SCHEDULED` state — proving `status=closed` on `/v1/ndr` indicates **NDR workflow closure**, NOT physical delivery.
- **Confirmed `RTO`**: `0` records in inspected closed/open NDRs. While `POST /v1/shipments/{awb}/rto` exists for workflow-initiated RTO, there is no historical or courier-completed RTO dataset.

---

## 8. Outcome Data Quality Assessment

- **Provenance**: Sandbox data is `OBSERVED` at the sandbox API boundary for NDR intake (`DELIVERY_FAILED`) and workflow write-backs (`REATTEMPT_SCHEDULED`), but lacks downstream physical carrier completion (`DELIVERED` / completed `RTO`).
- **Local PostgreSQL (`dellivery_ndr_rescue`)**: All operational tables (`shipments`, `ndr_events`, `recovery_outcome_events`, `recovery_decision_logs`, `recovery_reward_events`) currently have `0` rows.
- **Reliability**: `GET /v1/shipments/{awb}` can return `HTTP 500` (`DLVC98A100002`), requiring `TmsClient` retries and non-fatal error counting in `TmsOutcomeCollectorService`.

---

## 9. Phase 4 Readiness Blockers (`NOT_READY`)

`check_recovery_readiness` (`ml/src/reroutepilot_ml/models/recovery_trainer.py`) requires:
- `>= 200` `OBSERVED` + `VERIFIED` post-action records per target (`CUSTOMER_ENGAGED`, `ACTION_ACCEPTED`, `DELIVERED_AFTER_ACTION`, `RTO`), with `>= 20` positive and `>= 20` negative examples.
- **Current verified count**: `0`.
- **Checklist to unlock Phase 4**:
  1. Ingest `>= 200` `OBSERVED` shipments with verified `DELIVERED` or `RTO` outcomes from an authoritative carrier/TMS feed.
  2. Ensure `prediction_timestamp` precedes all post-action events (`occurred_at >= action_timestamp`).
  3. Keep `data/raw/sample_conversations.jsonl` (`499` messages) strictly evaluation-only.

---

## 10. Phase 5 Readiness Blockers (`NOT_READY`)

`LinUCBBandit` (`ml/src/reroutepilot_ml/models/linucb.py`) requires:
- `>= 100` `OBSERVED` `RecoveryDecisionLog` records paired with verified non-silence `RecoveryRewardEvent` rows (`reward-v2`).
- **Current count**: `0` decisions, `0` rewards.
- **Checklist to unlock Phase 5**:
  1. Persist `DecisionShadowService` logs (`PrismaDecisionLogSink`) on live/pilot workflows.
  2. Wire `recordActionExecution` to TMS write-backs and human overrides.
  3. Wire `attributeDelayedOutcomeReward` when verified `DELIVERED` / `RTO` outcomes arrive.
  4. Perform offline policy evaluation before promoting out of shadow mode.

---

## 11. Collector & Phase 4–7 Implementation Audit

| Component | File & Line | Audit Finding |
| --- | --- | --- |
| `TmsOutcomeCollectorService` | `apps/backend/src/modules/intelligence/tms-outcome-collector.ts:44-119` | Implemented & unit-tested, **but never instantiated or invoked** in `server.ts`, `BackgroundJobWorker`, or any route. No periodic polling job exists yet. |
| Pagination in collector | `tms-outcome-collector.ts:44-59` | Accepts caller-supplied `targets[]` rather than calling `TmsClient.listAllNdrs`. |
| Duplicate & provenance handling | `tms-outcome-collector.ts:92-110` | Correctly sets `DataProvenance.OBSERVED`, `sourceSystem: "TMS_API"`, deterministic `idempotencyKey`, and never marks `REATTEMPT_SCHEDULED` as `DELIVERED`. |
| `DecisionShadowService` | `apps/backend/src/modules/intelligence/decision-shadow.service.ts:166-281` | Only `InMemoryDecisionLogSink` exists; no `PrismaDecisionLogSink` yet. `recordActionExecution` (`line 230`) and `attributeDelayedOutcomeReward` (`line 247`) are not yet wired into `NdrRescueWorkflowEngine` write-backs. |
| `OperatorIntelligenceService` | `apps/backend/src/modules/intelligence/operator-intelligence.service.ts:94-354` | Wired in `server.ts:101` and `ops.routes.ts:747`; enforces `requireOpsAuth`, `resolveAuthorizedBrandScope`, pagination, and strict PII stripping (`lines 257-264`). |

---

## 12. Legitimate Alternative Data Sources

1. **Authoritative Carrier / 3PL Webhook Feed** (`shipment.delivered`, `shipment.rto_completed`):
   - *Fields*: `awb`, `brand_code`, `event_type`, `occurred_at` (UTC), `signature`/`HMAC`.
   - *Integration*: Authenticated webhook route -> `RecoveryOutcomeService.ingestOutcomeEvent` (`OBSERVED`, `VERIFIED`) -> `DecisionShadowService.attributeDelayedOutcomeReward`.
2. **Historical TMS / Operations CSV/JSONL Export** (anonymized/PII-stripped):
   - *Fields*: `awb`, `brand`, `ndr_reason`, `action_taken`, `action_at`, `final_status` (`DELIVERED`/`RTO`), `final_at`.
   - *Integration*: Batch loader -> `recovery_outcome_events` (`OBSERVED`, `VERIFIED`) -> `recovery_trainer.py`.
3. **Future ReRoutePilot Operational Telemetry**:
   - *Integration*: Persist `PrismaDecisionLogSink` + `BackgroundJobWorker` polling `TmsOutcomeCollectorService` against production TMS endpoints.

---

## 13. Recommended Data Acquisition Architecture

`TMS/Carrier Delivery Webhook or Batch Export` -> `Outcome Ingestion Endpoint (HMAC/Auth + Idempotency)` -> `RecoveryOutcomeService (PostgreSQL recovery_outcome_events + conflict check)` -> `Delayed Reward Attribution (recovery_reward_events)` -> `Offline Readiness Check & Training (recovery_trainer.py / linucb.py)`.

---

## 14. Exact Next Implementation Steps (When Approved)

1. Implement `PrismaOutcomePersistenceAdapter` and `PrismaDecisionLogSink` backed by PostgreSQL.
2. Wire `DecisionShadowService` (`evaluateAndLogShadowDecision`, `recordActionExecution`, `attributeDelayedOutcomeReward`) into `NdrRescueWorkflowEngine` and `server.ts`.
3. Add a scheduled `BackgroundJobWorker` task or ops-authenticated sync endpoint invoking `TmsOutcomeCollectorService`.
4. Connect a real carrier/TMS delivery-completion feed (`DELIVERED` / `RTO`) to unlock Phase 4 and Phase 5 training.

---

## 15. Uncertainties & Limitations

- Only `5` of `100` open NDR AWBs were queried individually via `GET /v1/shipments/{awb}` to respect the `30 req/min` sandbox rate limit.
- `POST` write endpoints on the sandbox were intentionally not invoked during this read-only audit.
- `GET /v1/shipments/DLVC98A100002` returned `HTTP 500`, demonstrating sandbox flakiness.
