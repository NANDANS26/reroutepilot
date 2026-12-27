# Safety, Privacy & Policy Enforcement

This document describes the Phase 07 safety, privacy, opt-out, and policy enforcement layer implemented under [`apps/backend/src/modules/safety/`](../apps/backend/src/modules/safety/).

## 1. Safety Architecture

All safety-critical enforcement is deterministic and owned by the backend, never delegated solely to Gemini prompts:
- **Opt-Out Enforcement (`optout.service.ts`):** Deterministic multilingual `STOP` detection, `CustomerOptOut` persistence, reminder/conversation suppression, and `POST /v1/shipments/{awb}/opt-out` dispatch.
- **PII Protection (`pii.service.ts`):** Centralized text redaction and recursive metadata sanitization for logs, LLM context, and `ShipmentTimeline.metadata`.
- **Policy Enforcement (`policy.service.ts`):** Brand action/language gating, refund/discount/guarantee prohibition, and authoritative mapping from `OperationStatus` to customer-facing messages.

## 2. Opt-Out Detection & Suppression

- **Supported commands:** Clear English (`STOP`, `unsubscribe`, `opt out`, `stop messaging`, `don't contact me`), Hinglish (`mat bhejo`, `band karo`, `message mat karo`), Hindi (`स्टॉप`, `मैसेज बंद करो`, `संपर्क मत करो`), and Tamil (`நிறுத்து`, `செய்தி அனுப்பாதீர்கள்`).
- **False-positive protection:** Ordinary phrases such as *"near bus stop"* or *"please don't stop my delivery"* do not trigger opt-out.
- **Enforcement flow:**
  1. Checked deterministically before `AgentOrchestrator`.
  2. Persists `CustomerOptOut` (`status: ACTIVE`) scoped by `(brand_id, phone_hash)`.
  3. Cancels `SCHEDULED` `ReminderJob` rows (`CUSTOMER_OPTED_OUT`) and suppresses active conversations/shipments for that customer under that brand.
  4. Blocks `startConversation` and normal workflow turns for already opted-out customers.
  5. Repeated `STOP` commands are idempotent.
  6. If opt-out persistence fails, the engine fails safely without continuing automated outreach.
- **Re-subscription:** Ordinary messages never reactivate an opted-out customer. Explicit re-subscription (`explicitResubscribe`) requires verified phone identity and a separate explicit call.

## 3. Customer Identity & Tenant Scope

- Phone lookups and opt-out records use keyed **HMAC-SHA256** (`PHONE_HASH_SECRET`) scoped by `brand_id` (`UNIQUE (brand_id, phone_hash)`).
- An opt-out in Brand A never suppresses an unrelated customer or Brand B.
- Customers missing a phone number receive a per-shipment/per-ref sentinel HMAC (`missing_phone:...`) and `hasReliablePhoneIdentity = false`, preventing unrelated customers from sharing a placeholder identity.

## 4. PII Minimization & Logging Redaction

- **Gemini data flow:** Only `conversationStatus`, `currentState`, `ndrReasonCode`, masked `courierRemark`, `shipmentStatus`, `paymentMode`, `city`, `confirmedState` (booleans/codes/city/pincode), and the last 8 messages (masked via `redactSensitiveText`) are sent to Gemini. Stored `customers.phone`, `customers.displayName`, and API keys are never sent.
- **Logging:** Pino logger (`src/config/logger.ts`) redacts `authorization`, `apiKey`, `api_key`, `tms_api_key`, `token`, `password`, `phone`, `customer_phone`, `address`, and `line1`. Request logger (`requestLogger.ts`) never logs headers, bodies, or query strings.
- **Metadata persistence:** `PrismaWorkflowRepository` runs `sanitizeMetadata()` on `ShipmentTimeline.metadata` before writing.

## 5. Brand Policy, Refund/Discount & Delivery Promise Restrictions

- `PolicyService.canExecuteAction()` blocks any TMS write not present in `BrandConfig.allowedActions`.
- `PolicyService.enforceSafeCustomerResponse()` blocks refund, discount, cashback, fee-waiver, and unsupported delivery-guarantee claims across **EN, HI, HINGLISH, and TA**, replacing them with a localized polite refusal.
- **Authoritative Operation-State Mapping (`mapOperationStateToResponse`):**
  - `NOT_DISPATCHED`, `PENDING`, `IN_PROGRESS`, `UNKNOWN`, and `FAILED` **never** emit confirmation/success claims.
  - Only `OperationStatus.SUCCEEDED` produces a confirmed operation message.

## 6. Prompt-Injection, Abuse & Off-Topic Handling

- Customer messages are wrapped in untrusted delimiters (`<<<BEGIN_UNTRUSTED_CUSTOMER_MESSAGE>>>`) and never treated as system authority.
- `detectPromptInjection` flags injection patterns; `enforceSafeCustomerResponse` blocks leaked secrets or system prompt markers.
- Abusive messages close politely (`CLOSED_POLITELY`) without arguing or triggering TMS writes; off-topic messages redirect politely; ordinary frustrated complaints remain eligible for delivery assistance.

## 7. Known Limitations

- **Encryption at rest / field-level encryption:** Field-level encryption for `customers.phone` is **not** implemented in Phase 07; `customers.phone` remains nullable and omitted during routine NDR sync and seeding.
- **Live PostgreSQL & live API verification:** Phase 07 tests use in-memory repositories and mocked providers because local PostgreSQL is stopped and `.env` has no live `GEMINI_API_KEY` or `TMS_API_KEY`.
