# NDR Rescue Workflows & TMS Write-back

This document describes the Phase 06 persistent NDR rescue workflow engine implemented under [`apps/backend/src/modules/workflow/`](../apps/backend/src/modules/workflow/).

## 1. Architecture & Execution Pipeline

```text
NDR Event → Conversation → Agent Interpretation → Backend Validation → Customer Confirmation → TMS Operation → Persisted Outcome → Customer Response
```

**Strict boundary:** Gemini only interprets language and extracts entities. Deterministic backend validators, brand configuration, confirmation gates, and `TmsIdempotencyService` own all state transitions and TMS writes. Customer-facing operation outcomes are generated from backend-verified results, never from Gemini's suggested response.

## 2. State Machine (`WorkflowState`)

| State | Meaning |
| --- | --- |
| `NDR_RECEIVED` | Initial conversation created for an NDR event. |
| `COLLECTING_INFO` | Collecting missing or corrected delivery details. |
| `AWAITING_CONFIRMATION` | Validated details presented; waiting for explicit customer confirmation. |
| `TMS_SUCCEEDED` / `COMPLETED` | TMS confirmed write-back; shipment, NDR, state, and timeline updated. |
| `TMS_UNKNOWN` | HTTP write response lost; reconciliation attempted via `GET /v1/shipments/{awb}` and preserved as `UNKNOWN` if unconfirmed. |
| `TMS_FAILED` | TMS rejected write; handed over for operations review. |
| `CANCELLED` | Customer cancelled pending request before dispatch. |
| `ESCALATED` | Disallowed by brand policy or requires human handling. |
| `OPTED_OUT` | Customer requested `STOP` / opt-out. |

## 3. Reason-Specific Workflows

- **`CUSTOMER_NOT_REACHABLE` & `FUTURE_DELIVERY_REQUESTED`:** Collect and validate IST date + slot (`morning` | `afternoon` | `evening`) → require confirmation → `POST /v1/shipments/{awb}/reattempt`.
- **`ADDRESS_ISSUE`:** Collect `line1`, `landmark`, `city`, `pincode` → validate fields + verify serviceability via `GET /v1/pincodes/{pincode}` → reject unserviceable/invalid pincode without overwriting existing shipment address → require confirmation → `POST /v1/shipments/{awb}/address`.
- **`COD_NOT_READY`:** Check brand `allowedActions` for `SWITCH_PAYMENT_MODE` → require explicit confirmation → `POST /v1/shipments/{awb}/payment-mode` (`{ "mode": "prepaid" }`). Never claims payment itself is completed.
- **`CUSTOMER_REFUSED`:** Offer reconsideration for reattempt; on explicit refusal, check `CONFIRM_RTO` policy → require explicit RTO confirmation (never triggers on ambiguity) → `POST /v1/shipments/{awb}/rto`.
- **`OTHER`:** Safe clarification without inferring automated TMS writes.

## 4. IST Date & Slot Validation (`validators/reattempt.validator.ts`)

- Computes current calendar date in `Asia/Kolkata` (`IST`) at runtime.
- Permits today (`0`) through `+3` days inclusive; rejects past dates (`PAST_DATE`), `> +3` days (`OUT_OF_RANGE`), Sundays (`SUNDAY_NOT_ALLOWED`), and ambiguous expressions (`AMBIGUOUS_DATE`).
- Formats TMS date as `YYYY-MM-DD` and PostgreSQL `DATE` as UTC-anchored midnight to prevent timezone shift bugs.

## 5. Idempotency, Operation-Specific Reconciliation & `UNKNOWN` Handling

- Incoming messages are deduplicated via `providerMessageRef` and ordered atomically via `sequenceNo`.
- Every TMS write generates a deterministic `idempotencyKey` via `generateIdempotencyKey` and executes through `TmsIdempotencyService`.
- Duplicate confirmations reuse the existing operation without re-calling the TMS. Concurrent confirmations while an operation is `IN_PROGRESS` return `TMS_PENDING` (never `FAILED` and never `SUCCEEDED`).
- **Operation-specific reconciliation (`TmsReconciliationService` via `GET /v1/shipments/{awb}`):**
  - Timeline entries older than `operation.startedAt` (minus 5s clock tolerance) or tagged with a different `ndr_id` are ignored so unrelated NDRs cannot contaminate reconciliation.
  - **`SCHEDULE_REATTEMPT`:** Requires a fresh timeline reattempt/reschedule entry matching `date` and `slot`. Status string alone is inconclusive.
  - **`UPDATE_ADDRESS`:** Requires a fresh timeline address entry (matching `pincode` when present). Current `shipment.address` matching alone is **inconclusive** (the shipment may already have held that address before the operation).
  - **`SWITCH_PAYMENT_MODE`:** Requires a fresh timeline prepaid/payment entry OR a verified `COD → prepaid` transition (`previousPaymentMode === "COD"` captured pre-dispatch and `shipment.payment_mode === "prepaid"`). Pre-existing prepaid state is never mistaken for success.
  - **`CONFIRM_RTO` / `OPT_OUT`:** Requires a fresh timeline RTO / opt-out entry. Current shipment status string alone (including later `delivered` states) is **inconclusive** and preserves `UNKNOWN`.
- If evidence is inconclusive, `TMS_UNKNOWN` is strictly preserved and the customer is told the request is being verified (never falsely told it succeeded).

## 6. Known Limitations

- The Dellivery TMS sandbox `/` documentation does not specify exact field names inside `GET /v1/shipments/{awb}` `timeline` entries or a dedicated operation-status endpoint. Until live sandbox responses are inspected, reconciliation conservatively preserves `UNKNOWN` whenever timeline evidence is absent or ambiguous.
- Automated tests in [`apps/backend/tests/workflow.test.ts`](../apps/backend/tests/workflow.test.ts) use `InMemoryWorkflowRepo`, `InMemoryOpStore`, mocked `LlmProvider`, and mocked `fetch`. Live PostgreSQL, live Gemini, and live TMS sandbox calls remain unexecuted in this environment.
- Full `CustomerOptOut` suppression enforcement belongs to Phase 07; background reminder workers belong to Phase 08.
