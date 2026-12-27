# Phase 09 — Customer Chat Application & Conversation Experience

## 1. Architecture Overview

Phase 09 delivers a WhatsApp-inspired, mobile-first customer chat web application (`apps/frontend/`) integrated with a scoped customer chat API (`apps/backend/src/modules/chat/`).

All business decisions, multilingual intent detection, IST date/slot validation, pincode verification, STOP opt-out enforcement, human takeover pauses, and TMS write-backs remain strictly owned by the existing backend `NdrRescueWorkflowEngine`, `AgentOrchestrator`, `OptOutService`, `PolicyService`, and `HumanTakeoverService`.

This is a **web-based WhatsApp-style customer experience**, not a live WhatsApp Business API integration.

---

## 2. Frontend Routes & Components

### Entry & Routing
- `apps/frontend/src/App.tsx` renders `CustomerChatPage` (and switches to the internal Operations Console at `/ops`).
- Supports authorized customer links bootstrapped via URL fragment (`#c=<conversationId>&t=<accessToken>`) or launching a **Synthetic Demo Mode** session when opened without parameters.
- On initial mount, `CustomerChatPage` extracts `c` and `t` from `window.location.hash` into React in-memory state and immediately scrubs the fragment via `window.history.replaceState`.
- Legacy query-string tokens (`?c=...&t=...`) are explicitly rejected on both the frontend and backend (`400 QUERY_TOKEN_NOT_ALLOWED`).
- Tokens are held strictly in memory (never written to `localStorage`, `sessionStorage`, `IndexedDB`, or cookies), sent exclusively via `Authorization: Bearer <token>`, and protected with `Referrer-Policy: no-referrer` on both HTML meta tags and HTTP responses.

### Components (`apps/frontend/src/components/chat/` & `apps/frontend/src/pages/`)
- `CustomerChatPage`: Orchestrates conversation loading, access-denied/error states, in-flight send locking, retry with preserved `clientMessageId`, and human assistance requests.
- `ChatHeader`: Brand identity, AWB reference, active language label, "Talk to Human" trigger, and explicit "Synthetic Demo" badge when `isDemo` is true.
- `ShipmentContextBanner`: Customer-safe summary (delivery status label, failed reason label, item summary, `COD`/`PREPAID`). Does not expose internal IDs, full street addresses, phone numbers, TMS keys, or confidence scores.
- `StatusNoticeBanner`: Truthful backend-verified status banners for `SUCCEEDED`, `PENDING`/`UNKNOWN`, `FAILED`, `HUMAN_TAKEOVER_REQUESTED`, `CUSTOMER_OPTED_OUT`, and `CONVERSATION_CLOSED`.
- `MessageList`: Chronological WhatsApp-style message bubbles (right-aligned customer, left-aligned assistant/human specialist, centered system notices) with native script rendering (`EN`, `HI`, `HINGLISH`, `TA`) and retry controls.
- `StructuredActionPanel`: Backend-driven interactive controls for `REATTEMPT_SLOTS` (IST dates excluding Sundays + `MORNING`/`AFTERNOON`/`EVENING`), `ADDRESS_FORM`, `PREPAID_CONFIRM`, and `RTO_CONFIRM`. Submitting a control sends a customer message to the backend and waits for backend verification.
- `MessageComposer`: Enter-to-send, Shift+Enter newline, empty-message validation, 1,000-character limit, and disabled state when `canReply === false` or a request is in flight.
- `DemoLauncher`: Lets evaluators launch synthetic demo sessions for all 6 NDR scenarios (`CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `FUTURE_DELIVERY_REQUESTED`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `OTHER`) in English, Hindi, Hinglish, or Tamil.

---

## 3. Backend Customer Chat API & Authorization

Mounted at `/api/chat` in `apps/backend/src/app.ts` (`createCustomerChatRouter`):

### Scoped Access Authorization (`chat.token.ts`)
- Customer-facing routes **never** rely on a guessable `conversationId` alone.
- `issueChatAccessToken` signs an HMAC-SHA256 payload (`v: 1`, `conversationId`, `brandId`, `customerId`, `mode`, `exp`) using `CHAT_TOKEN_SECRET`.
- `verifyChatAccessToken` validates the signature with `timingSafeEqual`, checks expiration, and binds `token.conversationId === req.params.conversationId`.
- All repository reads (`loadCustomerChatRecord`) scope by `(conversationId, brandId, customerId)`. Browser-supplied tenant/brand/customer IDs are never accepted.
- Fails closed (`503 CHAT_TOKEN_UNCONFIGURED`) if `CHAT_TOKEN_SECRET` is not configured.
- Protected by per-IP + per-conversation sliding-window rate limiting (`429 RATE_LIMITED`).

### Endpoints
- `GET /api/chat/conversations/:conversationId` — Returns `{ view: CustomerChatView }`.
- `POST /api/chat/conversations/:conversationId/messages` — Body `{ message, clientMessageId? }`. Delegates to `NdrRescueWorkflowEngine.handleCustomerMessage` with `providerMessageRef = web_<clientMessageId>` for idempotent deduplication. Returns `{ view, duplicateSkipped }`.
- `POST /api/chat/conversations/:conversationId/human-takeover` — Body `{ reason? }`. Delegates to `HumanTakeoverService.requestTakeover`, pauses AI, and returns `{ view }`.
- `POST /api/chat/demo/sessions` — Body `{ scenario, language? }`. Available only when `DEMO_MODE_ENABLED=true`. Initializes a synthetic demo conversation (`DEMO-AWB-*`) backed by the real workflow engine and returns `{ accessToken, view }`.

---

## 4. Safety, STOP Opt-Out & Human Takeover

- **STOP / Opt-Out**: Handled deterministically by `NdrRescueWorkflowEngine` + `OptOutService`. Immediately transitions `view.optedOut = true`, `canReply = false`, disables the composer, and rejects subsequent messages with `409 CUSTOMER_OPTED_OUT`. The UI provides no shortcut to re-subscribe.
- **Human Takeover**: Clicking "Talk to Human" or requesting human support in chat invokes `HumanTakeoverService.requestTakeover`, pauses AI, cancels scheduled reminders, and disables automated replies until an operator explicitly resumes automation via internal operations.
- **Truthful Outcomes**: `ACTION_SUCCEEDED` is shown only when the backend reports `OperationStatus.SUCCEEDED`. `TMS_UNKNOWN` / `TMS_PENDING` renders `ACTION_PENDING_VERIFICATION` and advises the customer not to resubmit.

---

## 5. Known Limitations

1. **Web Simulation Only**: No live WhatsApp Business API webhook/provider is connected in Phase 09.
2. **In-Memory Demo Store**: `DemoChatSessionService` uses an in-memory `InMemoryDemoStore` and dry-run TMS adapter when `DEMO_MODE_ENABLED=true`. Demo sessions do **not** survive backend restarts.
3. **In-Memory Token Session**: Because access tokens are intentionally never persisted to browser storage, refreshing a customer chat page after the URL fragment has been scrubbed requires re-opening the original `#c=...&t=...` link (or starting a new demo session).
4. **Phase 08 Carry-Forward**: PostgreSQL-specific `FOR UPDATE SKIP LOCKED` queue behavior remains unverified against a live database while local PostgreSQL is stopped.
