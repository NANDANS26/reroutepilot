# Database Architecture — Dellivery NDR Rescue

## 1. Architecture Overview

Dellivery NDR Rescue uses **PostgreSQL** with **Prisma ORM 6** (`prisma@6.19.3`, `@prisma/client@6.19.3`).

The schema is defined in [`apps/backend/prisma/schema.prisma`](../apps/backend/prisma/schema.prisma) and initialized via the version-controlled migration [`apps/backend/prisma/migrations/20261222192300_init_domain_schema/migration.sql`](../apps/backend/prisma/migrations/20261222192300_init_domain_schema/migration.sql).

Core design goals:
- Normalized relational modeling (15 models, 19 enums).
- Strong referential integrity using `ON DELETE RESTRICT` so historical shipment, NDR, operation, and audit records are never silently cascaded away.
- Explicit tenant/brand scoping (`Brand` + `tenantKeyId`) on operational tables.
- Separation of customer PII from shipment-specific delivery addresses and operational metadata.
- Idempotent TMS write-back tracking with explicit `UNKNOWN` outcome support.
- Persistent reminder job storage that survives backend restarts.

## 2. Entity Descriptions

| Model | Table | Purpose |
| --- | --- | --- |
| `Brand` | `brands` | D2C brand root entity used for tenant/brand isolation. |
| `BrandConfig` | `brand_configs` | Versioned per-brand tone, supported languages, allowed actions, and reminder limits. |
| `Customer` | `customers` | Controlled customer identity and PII store, keyed per brand by `phone_hash`. |
| `Shipment` | `shipments` | Shipment record scoped by `(tenant_key_id, awb)` with shipment-specific delivery address. |
| `NdrEvent` | `ndr_events` | Individual failed delivery attempt linked to a shipment; supports multiple NDRs per shipment. |
| `Conversation` | `conversations` | Rescue conversation tied to a specific NDR event and shipment; tracks state, language, AI pause, and reminder count. |
| `Message` | `messages` | Individual customer, AI, operator, or system messages with deterministic `sequence_no` ordering. |
| `ConversationState` | `conversation_states` | 1:1 structured rescue data and outcome (IST date, slot, corrected address, payment preference, confirmation). |
| `ShipmentOperation` | `shipment_operations` | Idempotent TMS write-back operation records (`PENDING`, `IN_PROGRESS`, `SUCCEEDED`, `FAILED`, `UNKNOWN`). |
| `ShipmentTimeline` | `shipment_timeline` | Append-oriented audit log of shipment, NDR, conversation, and operation events. |
| `CustomerOptOut` | `customer_opt_outs` | Persistent `STOP` / opt-out communication suppression records scoped by `(brand_id, phone_hash)`. |
| `ReminderJob` | `reminder_jobs` | Persistent DB-backed job records enforcing at most one reminder per conversation via `dedupe_key`. |
| `HumanTakeover` | `human_takeovers` | Operator takeover lifecycle records linked to conversations. |
| `EvaluationRun` | `evaluation_runs` | Metadata and aggregate metrics for a 300-conversation evaluation run. |
| `EvaluationResult` | `evaluation_results` | Per-case expected vs actual outcome, language, action, and safety results. |

## 3. Entity Relationship Explanation

- One `Brand` owns many `BrandConfig`, `Customer`, `Shipment`, `NdrEvent`, `Conversation`, `ShipmentOperation`, `ShipmentTimeline`, and `CustomerOptOut` records.
- One `Customer` can have many `Shipment` records under the same brand.
- One `Shipment` can experience many `NdrEvent` records over its lifetime, many `Conversation` records, many `ShipmentOperation` records, and many `ShipmentTimeline` events.
- Every `Conversation` belongs to a specific `NdrEvent` (and its `Shipment` and `Brand`), allowing recontact history without overwriting earlier conversations.
- One `Conversation` has many `Message` records, one optional 1:1 `ConversationState`, many `ReminderJob` records, many `HumanTakeover` records, and optional linked `ShipmentOperation` and `ShipmentTimeline` records.
- One `EvaluationRun` contains many `EvaluationResult` rows.

## 4. ER Diagram

```mermaid
erDiagram
    Brand ||--o{ BrandConfig : configures
    Brand ||--o{ Customer : owns
    Brand ||--o{ Shipment : owns
    Brand ||--o{ NdrEvent : scopes
    Brand ||--o{ Conversation : scopes
    Brand ||--o{ CustomerOptOut : scopes
    Brand ||--o{ ShipmentOperation : scopes
    Brand ||--o{ ShipmentTimeline : scopes

    Customer ||--o{ Shipment : receives
    Customer ||--o{ CustomerOptOut : suppresses

    Shipment ||--o{ NdrEvent : experiences
    Shipment ||--o{ Conversation : tracks
    Shipment ||--o{ ShipmentOperation : executes
    Shipment ||--o{ ShipmentTimeline : audits

    NdrEvent ||--o{ Conversation : triggers
    NdrEvent ||--o{ ShipmentOperation : relates_to
    NdrEvent ||--o{ ShipmentTimeline : records

    Conversation ||--o{ Message : contains
    Conversation ||--o| ConversationState : captures
    Conversation ||--o{ ShipmentOperation : initiates
    Conversation ||--o{ ShipmentTimeline : logs
    Conversation ||--o{ ReminderJob : schedules
    Conversation ||--o{ HumanTakeover : escalates

    ShipmentOperation ||--o{ ShipmentTimeline : audits
    EvaluationRun ||--o{ EvaluationResult : contains
```

## 5. Important Relationships & Design Decisions

- **AWB uniqueness is tenant-scoped:** `(tenant_key_id, awb)` is unique rather than `awb` globally, so two TMS tenants cannot collide.
- **NDR uniqueness is tenant-scoped:** `(tenant_key_id, external_ndr_id)` prevents duplicate ingestion during polling/webhook overlap while allowing multiple NDR events per shipment.
- **`tenant_key_id` is NOT an API key:** It is a logical tenant identifier (e.g. a name or hash). TMS Bearer keys live only in environment/secret storage.
- **Flexible `event_type`:** `ShipmentTimeline.event_type` is `VARCHAR(64)` rather than a Postgres enum so new audit events can be introduced in later phases without enum DDL migrations.
- **Deterministic message ordering:** `Message` uses `UNIQUE (conversation_id, sequence_no)` so ordering never depends on wall-clock timestamp ties.
- **Recontact-friendly conversations:** No hard unique constraint on `ndr_event_id` alone, preserving history if an NDR requires follow-up or recontact.

## 6. Unique Constraints

| Table | Columns | Purpose |
| --- | --- | --- |
| `brands` | `(code)` | Unique brand slug/identifier. |
| `brand_configs` | `(brand_id, version)` | Unique version number per brand. |
| `customers` | `(brand_id, phone_hash)` | One customer identity per hashed phone per brand. |
| `shipments` | `(tenant_key_id, awb)` | Tenant-scoped AWB uniqueness. |
| `ndr_events` | `(tenant_key_id, external_ndr_id)` | Prevent duplicate NDR event ingestion. |
| `messages` | `(conversation_id, sequence_no)` | Deterministic per-conversation message sequence. |
| `messages` | `(provider_message_ref)` | Deduplicate external provider message callbacks (NULLs allowed). |
| `conversation_states` | `(conversation_id)` | 1:1 structured outcome state per conversation. |
| `shipment_operations` | `(idempotency_key)` | Global idempotency guard for TMS write-back operations. |
| `customer_opt_outs` | `(brand_id, phone_hash)` | Single opt-out record per customer phone hash per brand. |
| `reminder_jobs` | `(dedupe_key)` | Prevent duplicate reminder scheduling (e.g. `reminder:<conversationId>`). |
| `evaluation_results` | `(run_id, external_case_id)` | One result row per test case per evaluation run. |

## 7. Foreign-Key & Cascade Behavior

All foreign keys use **`ON DELETE RESTRICT`** (`onDelete: Restrict`).

Rationale:
- Prevents accidental cascading deletion of historical shipments, NDR events, TMS operations, opt-outs, or audit timeline entries.
- Brands and configurations are deactivated via `is_active = false` rather than deleted.

### Explicit SQL CHECK Constraints

Added in `migration.sql` beyond Prisma DSL:
- `brand_configs`: `version >= 1`, `max_reminders >= 0`
- `shipments`: `cod_amount IS NULL OR cod_amount >= 0`
- `ndr_events`: `attempt_no >= 1`
- `conversations`: `reminder_count >= 0`
- `messages`: `sequence_no >= 1`
- `shipment_operations`: `attempt_count >= 0`
- `reminder_jobs`: `attempt_count >= 0`
- `evaluation_runs`: `total_cases >= 0 AND passed_cases >= 0 AND failed_cases >= 0`

## 8. Indexing Strategy

| Table | Index | Supported Query |
| --- | --- | --- |
| `brand_configs` | `(brand_id, is_active)` | Load active config for a brand. |
| `customers` | `(brand_id, external_customer_ref)` | Look up customer by external reference within brand. |
| `shipments` | `(brand_id, status, updated_at)` | Brand-scoped operations dashboard listing & status filter. |
| `shipments` | `(brand_id, awb)` | Brand-scoped AWB lookup. |
| `shipments` | `(customer_id)` | Customer shipment history. |
| `shipments` | `(pincode)` | Pincode reporting / serviceability checks. |
| `ndr_events` | `(shipment_id, attempt_no)` | Shipment NDR history ordered by attempt. |
| `ndr_events` | `(brand_id, processing_status, attempted_at)` | Brand-scoped pending NDR queue. |
| `ndr_events` | `(processing_status, created_at)` | Background sweep for pending NDRs. |
| `conversations` | `(ndr_event_id, status)` | Active conversation lookup per NDR. |
| `conversations` | `(shipment_id, created_at)` | Shipment conversation history. |
| `conversations` | `(brand_id, status, last_activity_at)` | Ops console conversation filtering & recency sort. |
| `messages` | `(conversation_id, created_at)` | Chronological message fetch. |
| `conversation_states` | `(outcome, resolved_at)` | Rescue outcome analytics. |
| `shipment_operations` | `(status, updated_at)` | Worker reconciliation of `PENDING`, `IN_PROGRESS`, `UNKNOWN` writes. |
| `shipment_operations` | `(shipment_id, operation_type, created_at)` | Per-shipment operation history. |
| `shipment_operations` | `(conversation_id)` | Operations triggered by a conversation. |
| `shipment_timeline` | `(shipment_id, occurred_at)` | Chronological shipment audit timeline. |
| `shipment_timeline` | `(brand_id, event_type, occurred_at)` | Brand-scoped event analytics/audit. |
| `customer_opt_outs` | `(phone_hash, status)` | Fast suppression check on phone hash. |
| `reminder_jobs` | `(status, scheduled_for)` | Due-job polling by persistent reminder worker. |
| `reminder_jobs` | `(conversation_id, job_type)` | Conversation job lookup/cancellation. |
| `human_takeovers` | `(conversation_id, status)` | Active takeover check for AI pause. |
| `human_takeovers` | `(operator_ref, status)` | Operator active takeover queue. |
| `evaluation_runs` | `(started_at)` | Recent evaluation runs listing. |
| `evaluation_results` | `(run_id, outcome_correct)` | Run pass/fail filtering. |
| `evaluation_results` | `(run_id, reason_code)` | Reason-wise evaluation accuracy breakdown. |

## 9. Idempotency Model & Transaction Boundaries

1. Before invoking any TMS write endpoint (Phase 03/06), the backend creates a `ShipmentOperation` row with a unique `idempotency_key` and `status = PENDING` inside a database transaction.
2. When dispatching the HTTP request, transition to `IN_PROGRESS` and increment `attempt_count`.
3. On confirmed TMS success, set `SUCCEEDED` and `completed_at`.
4. On definitive non-retryable client error (e.g. HTTP 400), set `FAILED` with sanitized error metadata.
5. On timeout, network drop, or lost response after send, set `UNKNOWN` — **never** blindly mark as `FAILED` or mint a new `idempotency_key`. Reconcile via TMS shipment state/timeline in a subsequent worker pass.

## 10. Shipment Timeline Design

`shipment_timeline` is append-oriented. Application code inserts new rows for every significant event (`NDR_RECEIVED`, `CUSTOMER_CONTACTED`, `TMS_WRITE_REQUESTED`, `TMS_WRITE_SUCCEEDED`, `HUMAN_TAKEOVER`, `CUSTOMER_OPTED_OUT`, `RTO_CONFIRMED`, etc.) and never overwrites prior rows when current status changes.

## 11. Customer Opt-Out Model

`customer_opt_outs` enforces uniqueness on `(brand_id, phone_hash)`.
- When a customer sends `STOP`, the backend records `status = ACTIVE` and suppresses outbound messages and reminders for that customer under that brand.
- Business decision: Brand-scoped opt-out aligns with tenant isolation so brands control their communication lists independently. If legal/policy later requires global cross-brand suppression, backend checks can query `WHERE phone_hash = $1 AND status = 'ACTIVE'` across brands using the existing `(phone_hash, status)` index without requiring a schema change.

## 12. Data Privacy, Phone Hashing & Tenant Isolation Guarantees

### Keyed HMAC-SHA256 Phone Lookup (`src/shared/phoneHash.ts`)
- Plain SHA-256 is **not** used for phone numbers (vulnerable to brute-force reversal over the small phone number keyspace).
- Phone lookups and opt-out matching use **keyed HMAC-SHA256** (`computePhoneHash`) over digit-normalized phone numbers with `PHONE_HASH_SECRET` (minimum 16 chars, loaded from environment; never hardcoded).
- **Deterministic lookup:** Same normalized phone + same `PHONE_HASH_SECRET` yields the exact same 64-character hex digest for `UNIQUE (brand_id, phone_hash)` and opt-out lookups.
- **Secret management:** Store `PHONE_HASH_SECRET` only in `.env` (local) or secret manager (production). Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- **Key rotation implications:** Rotating `PHONE_HASH_SECRET` changes every derived digest. A rotation requires a dual-lookup window (check new HMAC, fall back to previous HMAC) and a background re-hash job reading the restricted `customers.phone` column (when populated).
- **Brand-scoped lookup:** Queries always pair `brand_id` with `phone_hash` (`UNIQUE (brand_id, phone_hash)`).

### Database-Enforced Composite Tenant & Relationship Integrity
PostgreSQL composite foreign keys guarantee consistency across parent/child chains:
- `shipments(customer_id, brand_id)` → `customers(id, brand_id)` (prevents cross-brand customer links)
- `ndr_events(shipment_id, brand_id, tenant_key_id)` → `shipments(id, brand_id, tenant_key_id)` (prevents cross-brand & cross-tenant NDR links)
- `conversations(shipment_id, brand_id)` → `shipments(id, brand_id)`
- `conversations(ndr_event_id, shipment_id, brand_id)` → `ndr_events(id, shipment_id, brand_id)` (prevents linking a conversation to an NDR from a different shipment or brand)
- `shipment_operations(shipment_id, brand_id)` → `shipments(id, brand_id)`
- `shipment_operations(ndr_event_id, shipment_id, brand_id)` → `ndr_events(id, shipment_id, brand_id)` (enforced when `ndr_event_id` is non-NULL via PostgreSQL `MATCH SIMPLE`)
- `shipment_operations(conversation_id, shipment_id, brand_id)` → `conversations(id, shipment_id, brand_id)` (enforced when `conversation_id` is non-NULL)
- `shipment_timeline` uses the same composite FKs for `shipment`, optional `ndr_event`, optional `conversation`, and optional `operation`.
- `customer_opt_outs(customer_id, brand_id)` → `customers(id, brand_id)` (enforced when `customer_id` is non-NULL)

### Backend Authorization Still Required
- Foreign keys protect **write consistency**; they do not enforce **read authorization**. Every backend query in Phases 03–12 must explicitly scope reads by authenticated `brand_id` / `tenant_key_id`.
- `customers.phone` is currently a nullable restricted plaintext column (field-level encryption is **not** yet implemented in Phase 02). Never log it or pass it to LLM prompts.
- **No API keys in DB:** TMS and Gemini keys remain in environment/secret storage only.

## 13. Timestamp & Timezone Strategy

- All persisted timestamps (`created_at`, `updated_at`, `attempted_at`, `occurred_at`, `scheduled_for`, etc.) use PostgreSQL **`TIMESTAMPTZ(3)`** stored in **UTC**.
- Customer-requested delivery scheduling dates (`conversation_states.requested_date_ist`) use PostgreSQL **`DATE`** representing the explicit **IST (`Asia/Kolkata`)** calendar date to avoid UTC midnight off-by-one bugs.

## 14. Migration Workflow

- Schema file: `apps/backend/prisma/schema.prisma`
- Initial migration: `apps/backend/prisma/migrations/20261222192300_init_domain_schema/migration.sql`
- Lock file: `apps/backend/prisma/migrations/migration_lock.toml`

Commands (from repo root):
```bash
npm run db:validate        # Validate Prisma schema syntax
npm run db:generate        # Regenerate Prisma Client
npm run db:migrate:deploy  # Apply pending migrations against DATABASE_URL
```

## 15. Seed Workflow

Deterministic, idempotent synthetic seed: [`apps/backend/prisma/seed.ts`](../apps/backend/prisma/seed.ts).
- Contains zero real customer PII, zero API keys, and zero raw pilot-pack records.
- Safe to re-run repeatedly (uses `upsert` and existence checks).

Command (requires live PostgreSQL + migrated schema):
```bash
npm run db:seed
```

## 16. Known Limitations & Future Considerations

- **Live migration not yet applied in this environment:** PostgreSQL 18 is installed locally (`postgresql-x64-18` service currently `Stopped`) with no `.env` / `DATABASE_URL` configured. To run a real migration test: start `postgresql-x64-18`, create a local database, set `DATABASE_URL` and `PHONE_HASH_SECRET` in `.env`, then run `npm run db:migrate:deploy` and `npm run db:seed`.
- **Verification scope:** Current tests in `apps/backend/tests/schema.test.ts` are **offline** migration SQL / Prisma DMMF artifact checks plus unit tests for `computePhoneHash`. Live PostgreSQL constraint execution tests require a running database.
- **No partial unique index yet** for "at most one OPEN conversation per NDR" (documented as an optional follow-up if concurrency testing calls for it).
- **Field-level encryption not yet implemented:** `customers.phone` is nullable and omitted from `seed.ts`, and `phone_hash` uses keyed HMAC-SHA256. KMS-backed field-level encryption for `customers.phone` is deferred to production hardening.
