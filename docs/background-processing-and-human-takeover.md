# Phase 08 — Background Processing, Automated Reminders & Human Takeover

## 1. Architecture Overview

Phase 08 implements persistent, restart-resilient background job processing, automated NDR follow-up reminders, send-time opt-out enforcement, and human takeover orchestration using the existing **PostgreSQL + Prisma** modular monolith (`apps/backend/src/modules/jobs/` and `apps/backend/src/modules/takeover/`).

No external queue infrastructure (Redis, BullMQ, Kafka, RabbitMQ) was introduced. All job state, leases, deduplication keys, and human takeover records are persisted in PostgreSQL.

---

## 2. Persistent Job Queue (`ReminderJob`)

### 2.1 Job Lifecycle

`ReminderJob` uses `JobStatus`:

- `SCHEDULED`: Waiting for `scheduledFor <= NOW()` (or awaiting retry backoff).
- `PROCESSING`: Atomically claimed by a worker with a unique `claimToken` and `leaseExpiresAt`.
- `COMPLETED`: Finished execution; `executedAt` and optional `providerMessageRef` are recorded.
- `FAILED`: Permanently failed (non-retryable error or `attemptCount >= maxAttempts`).
- `CANCELLED`: Cancelled due to customer reply, opt-out, human takeover, or shipment/NDR resolution.

### 2.2 Atomic Claiming & Crash Recovery

`PrismaJobRepository.claimNextDueJob` executes inside a Prisma transaction (`$transaction`) using PostgreSQL `FOR UPDATE SKIP LOCKED`:

1. Selects at most one eligible job where:
   - `status = 'SCHEDULED' AND scheduled_for <= NOW()`, OR
   - `status = 'PROCESSING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= NOW()` (expired lease recovery).
2. Updates the row atomically with `status = 'PROCESSING'`, a fresh UUID `claimToken`, `leaseExpiresAt = NOW() + leaseDurationMs`, and increments `attemptCount`.
3. Every subsequent state transition (`completeJob`, `saveProviderRef`, `rescheduleForRetry`, `failJobPermanently`, `cancelJob`) checks `WHERE id = jobId AND status = 'PROCESSING' AND claim_token = claimToken`. A stale worker whose lease expired cannot overwrite a job reclaimed by another worker.

### 2.3 Bounded Retries

`BackgroundJobWorker` computes retry delays with exponential backoff + jitter:

- `delay = min(retryMaxDelayMs, retryBaseDelayMs * 2^(attemptCount - 1))` plus up to 25% random jitter.
- Only retryable errors (`OutboundProviderError` with `retryable: true`) are rescheduled while `attemptCount < maxAttempts`.
- Non-retryable errors (`retryable: false`) or exhausted attempts transition the job to `FAILED` with a safe `lastErrorCode` (never raw credentials or PII).

### 2.4 Worker Lifecycle & Configuration

Controlled via environment variables (`apps/backend/src/config/env.ts`):

- `WORKER_ENABLED` (default `false`)
- `WORKER_POLL_INTERVAL_MS` (default `5000`)
- `WORKER_CONCURRENCY` (default `4`)
- `JOB_LEASE_DURATION_MS` (default `60000`)
- `REMINDER_DELAY_MINUTES` (default `120`)

`BackgroundJobWorker.stop()` stops future polling ticks and awaits all in-flight job promises (`Promise.allSettled`) for graceful shutdown.

---

## 3. Automated Customer Reminders

### 3.1 At-Most-One Policy

- Each conversation receives **at most one** automated reminder for an unanswered NDR rescue flow.
- Enforced at the database level via `ReminderJob.dedupeKey` (`@unique`) set to `reminder:<conversationId>`, and checked again at send time via `reminderCount >= 1` (`MessageSenderType.SYSTEM` / `REMINDER` audit check).
- Scheduled reminders are automatically cancelled (`cancelScheduledJobsForConversation`) when the customer replies, opts out, or a human takeover is requested.

### 3.2 Send-Time Eligibility & Opt-Out Enforcement

Immediately before calling `OutboundMessageProvider.sendMessage`, `ReminderService.evaluateEligibility` verifies:

1. `CustomerOptOut` status via `OptOutService.isSuppressed(...)` (both `customerId` and `phoneHash` when reliable).
2. `hasReliablePhoneIdentity === true` (fails safely with `MISSING_PHONE_IDENTITY` when phone is absent).
3. Conversation is not paused (`isAiPaused === false`) and is in an active automated status (`INITIATED` or `AWAITING_CUSTOMER`).
4. No customer reply arrived after outreach (`hasCustomerReplyAfterOutreach === false`).
5. No active `HumanTakeover` exists (`REQUESTED`, `ASSIGNED`, `IN_PROGRESS`, `ACTIVE`).
6. `Shipment.status` is `ACTIVE` or `NDR_OPEN`, and `NdrEvent.processingStatus` is `PENDING` or `IN_PROGRESS`.
7. `BrandConfig` permits reminders and WhatsApp outreach (`PolicyService`).
8. `reminderCount === 0`.

### 3.3 Crash Recovery & Exactly-Once Limitations

- Before calling the outbound provider, `ReminderService` checks `job.providerMessageRef`. If already persisted from an earlier attempt whose worker crashed before calling `completeJob`, it reconciles the message record without re-sending.
- **Unavoidable Distributed Race Window**: Because the PostgreSQL database and an external WhatsApp messaging API cannot participate in a single atomic 2PC transaction, there remains a narrow race window if a customer sends `STOP` in the milliseconds between the pre-dispatch DB eligibility check and the external HTTP request completing. We mitigate this by performing the `OptOutService` check immediately prior to provider dispatch, cancelling pending jobs transactionally on `STOP`, and persisting `providerMessageRef` immediately on provider acceptance.

### 3.4 Multilingual Reminder Templates

`buildLocalizedReminderText` generates short, polite, guarantee-free reminders in `EN`, `HI`, `HINGLISH`, and `TA`.

---

## 4. Missing-Phone Identity Hardening

In `apps/backend/src/modules/ndr/ndr.mapper.ts`, shipments without a customer phone number no longer share a static `"missing-phone"` HMAC sentinel:

- `buildMissingPhoneSentinelHash` derives a per-customer/per-shipment identifier: `cust:<externalCustomerRef>` when present, otherwise `awb:<awb>`.
- Unrelated missing-phone customers therefore receive distinct `phoneHash` values and cannot collide on `CustomerOptOut` or customer lookup.
- Automated reminders fail safely with `MISSING_PHONE_IDENTITY` whenever `hasReliablePhoneIdentity` is false.

---

## 5. Human Takeover Lifecycle & AI Pause

Implemented in `apps/backend/src/modules/takeover/takeover.service.ts` (`HumanTakeoverService`, `PrismaHumanTakeoverRepository`) with PostgreSQL tenant composite FK enforcement (`[conversationId, shipmentId, brandId]`):

- **States (`HumanTakeoverStatus`)**: `REQUESTED`, `ASSIGNED`, `IN_PROGRESS`, `ACTIVE`, `RELEASED`, `RESOLVED`, `CLOSED`.
- **Escalation (`requestTakeover`)**: Creates a takeover record (idempotent if one is already active), sets `Conversation.status = HUMAN_TAKEOVER` and `isAiPaused = true`, cancels scheduled `ReminderJob`s, and logs `HUMAN_TAKEOVER_REQUESTED` to `ShipmentTimeline`.
- **AI Suppression**: `NdrRescueWorkflowEngine` refuses automated AI processing whenever `conversation.isAiPaused === true` or `conversation.status === HUMAN_TAKEOVER`.
- **Resolution vs. Resume**: `resolveTakeover` marks the takeover `RESOLVED` or `CLOSED`, **leaving `isAiPaused = true`**. Resolving a takeover does NOT automatically resume AI. Automation resumes only via explicit `resumeAutomation` (which rejects if any active takeover remains).

---

## 6. Protected Internal Operational API

`createInternalOperationsRouter` mounts under `/api/internal` when `INTERNAL_API_TOKEN` is configured:

- **Fail-Closed Auth**: Returns `503 INTERNAL_API_DISABLED` if `INTERNAL_API_TOKEN` is unset, and `401 UNAUTHORIZED` if the `Authorization: Bearer <token>` header fails timing-safe comparison.
- **Endpoints**:
  - `POST /api/internal/takeovers` — Request/escalate human takeover
  - `GET /api/internal/takeovers/:conversationId?brandId=...` — Inspect takeover & AI pause state
  - `POST /api/internal/takeovers/:takeoverId/resolve` — Resolve/close takeover (AI stays paused)
  - `POST /api/internal/conversations/:conversationId/resume` — Explicitly resume AI automation
  - `GET /api/internal/jobs/:conversationId?brandId=...` — Inspect job status for a conversation

---

## 7. Verification Status

- Schema validation (`prisma validate`), Prisma client generation (`prisma generate`), TypeScript compilation, lint, build, and Vitest unit/service/HTTP tests (including `apps/backend/tests/jobs_takeover.test.ts`) are verified offline against in-memory repositories and mocked providers.
- **Live PostgreSQL Note**: Incremental migration `20261222213100_phase08_jobs_and_takeover` has been generated and validated with `prisma validate`, but has not yet been executed against a live PostgreSQL instance because the local PostgreSQL service is stopped in this environment.
