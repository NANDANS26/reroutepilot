# ReRoutePilot — Data & Domain Model

## 1. Pilot-Pack Source Datasets (`data/raw/`, gitignored)

- **`ndr_events.jsonl`** (`2,000` synthetic NDR records): Sample TMS NDR payloads containing `ndr_id`, `awb`, `brand`, `reason_code`, `courier_remark`, `attempt_no`, `attempted_at`, `payment_mode`, `cod_amount`, `customer`, `address`, and `items`. Used by the NDR sync/normalization tests (`ndr` module).
- **`sample_conversations.jsonl`** (`300` synthetic multilingual conversations): Contains `conversation_id`, `reason_code`, `language` (`en: 94`, `hi: 69`, `hinglish: 88`, `ta: 49`), `city`, `brand`, `customer_turns`, and `gold` (`action` plus optional `line1`, `landmark`, `pincode`, `must_reject_pincode`, `day_offset`, `slot`, `expected_behaviour`). Used exclusively by the Phase 12 evaluation harness (`eval` module).

## 2. Database Entities & Relationships (16 Domain Tables + `_prisma_migrations`)

- **Tenancy & Config**: `Brand` -> `BrandConfig` (versioned active policy: tone, supported languages, allowed actions, `maxReminders`) & `BrandConfigAudit` (operator, changed fields, timestamp).
- **Customers & Privacy**: `Customer` (`(brandId, phoneHash)` unique; `phoneHash` computed via keyed HMAC-SHA256 using `PHONE_HASH_SECRET`, never plain SHA-256) and `CustomerOptOut` (`ACTIVE` / `CANCELLED`).
- **Shipments & NDRs**: `Shipment` (`(tenantKeyId, awb)` unique, composite FK to `Brand`), `NdrEvent` (`(brandId, externalNdrId)` unique, supports multiple NDRs per shipment), `ShipmentOperation` (`idempotencyKey` unique, tracks `PENDING` / `IN_PROGRESS` / `SUCCEEDED` / `FAILED` / `UNKNOWN`), `ShipmentTimeline` (immutable audit trail).
- **Conversations & Workflows**: `Conversation` (bound to `(brandId, shipmentId, ndrEventId)`), `Message` (`(conversationId, sequenceNo)` unique), `ConversationState` (persisted IST date/slot/address/payment/confirmation state).
- **Background Jobs & Takeover**: `ReminderJob` (`dedupeKey` unique, `claimToken`, `leaseExpiresAt`), `HumanTakeover` (`REQUESTED` / `ASSIGNED` / `RESOLVED` / `CLOSED`).
- **Evaluation**: `EvaluationRun` (`id` UUID) and `EvaluationResult` (per-case outcome, language, safety, and `extractedFields` JSON).

## 3. Seed & Evaluation Separation & Limitations

- `apps/backend/prisma/seed.ts` seeds isolated synthetic brands/shipments for local development; `sample_conversations.jsonl` is never auto-loaded on production startup.
- Synthetic pilot data does not simulate post-reattempt physical delivery (`DELIVERED`), so `rescuedShipmentsVerified` is `0` in offline evaluation runs.
