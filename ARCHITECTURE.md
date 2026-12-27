# ReRoutePilot — System Architecture

## A. Project Overview
- **Product Name:** ReRoutePilot
- **Tagline:** *Every delivery deserves a second route.*
- **Product Description:** An AI-powered Delivery Recovery & Exception Management Platform that resolves failed Cash-on-Delivery (COD) and prepaid delivery attempts (Non-Delivery Reports, or NDRs) through multilingual customer engagement, deterministic policy validation, idempotent TMS write-backs, human takeover workflows, and operational decision support.
- **Core Problem:** First-attempt delivery failures stall in carrier hubs when buyers are unreachable, unavailable, missing cash, or have incomplete addresses—leading to expensive Return-to-Origin (RTO) losses and manual calling bottlenecks.
- **Primary Users & Responsibilities:**
  - **Customers:** Interact in English, Hindi, Hinglish, or Tamil via a WhatsApp-style web chat interface to schedule reattempts, correct addresses, consent to prepaid conversion, opt out (`STOP`), or request human support.
  - **Operations Teams:** Triage NDR queues, inspect shipment timelines, manage human takeovers, monitor analytics, inspect 3-dimension AI readiness, and run controlled simulations in the Operations Console (`/ops/*`).

---

## B. High-Level Architecture

```mermaid
flowchart TB
  subgraph Client["Frontend (Implemented — React + TypeScript + Vite :5173)"]
    PUB["Landing / Guided Demo / Playground / Customer Chat"]
    OPS["Operations Console (/ops/*)"]
  end

  subgraph Backend["Backend Modular Monolith (Implemented — Node.js + Express + Prisma :5000)"]
    CHAT["Chat & Demo Module (/api/chat/*)"]
    WF["NDR Rescue Workflow Engine & Policy Service"]
    AGENT["AgentOrchestrator (Gemini + Deterministic Safety)"]
    OPSM["Operations & Intelligence Module (/api/ops/*)"]
    TMSM["TmsClient (Rate Limit, Retry, Idempotency, Reconciliation)"]
    OUT["Outcome Ingestion (Collector, Importer, /api/webhooks/*)"]
    WRK["BackgroundJobWorker (Reminders & Outcome Sync)"]
  end

  subgraph Data["Persistence (Implemented — PostgreSQL :5432)"]
    PG[("PostgreSQL (22 Models, 6 Migrations)")]
  end

  subgraph ML["ML Service (Implemented — Python + FastAPI :8000)"]
    MLAPI["/predict/ndr, /predict/customer-intent, /predict/recovery*, /bandit/*, /simulation/run, /diagnostics/readiness"]
  end

  subgraph External["External & Sandbox Integrations"]
    GEM["Google Gemini API (Live NLU when key configured)"]
    TMSSB["Dellivery TMS Sandbox (d2fx6o52qv8n2b.cloudfront.net — Health & Dry-Run Verified)"]
    WABA["Live WhatsApp Business API (NOT IMPLEMENTED — Web Chat Used)"]
    CARRIER["Live Carrier Physical Delivery Webhooks (UNAVAILABLE — 0 Observed Outcomes)"]
  end

  PUB -->|"Fragment Bearer Auth"| CHAT
  OPS -->|"Operator Bearer Auth"| OPSM
  CHAT --> WF
  WF --> AGENT
  AGENT --> GEM
  AGENT -->|"Optional HTTP + Timeout Fallback"| MLAPI
  WF --> TMSM
  TMSM --> TMSSB
  OPSM --> PG
  CHAT --> PG
  OUT --> PG
  WRK --> PG
  OUT -.->|"Pending External Feed"| CARRIER
  CHAT -.->|"Not Provisioned"| WABA
```

---

## C. Application Components
1. **Frontend Application (`apps/frontend`):** React 19 + Vite SPA serving public/demo routes (`/`, `/demo`, `/playground`, `/chat`) and the Operations Console (`/ops/*`).
2. **Backend API (`apps/backend/src/app.ts`):** Express server exposing `/api/health`, `/api/ready`, `/api/chat/*`, `/api/ops/*`, `/api/internal/*`, and `/api/webhooks/*` with security headers, CORS, request IDs, and centralized error handling.
3. **Workflow Engine (`apps/backend/src/modules/workflow/workflow.engine.ts`):** Authoritative state machine (`NdrRescueWorkflowEngine`) controlling state transitions, IST date/slot validation (`today` to `+3 days`, Sunday excluded), address serviceability, confirmation enforcement, and TMS write dispatch.
4. **AI Provider Abstraction (`apps/backend/src/modules/agent/`):** `AgentOrchestrator` + `GeminiProvider` + `agent.schema.ts` (Zod validation) + `agent.safety.ts` (deterministic `STOP` pre-hook, prompt-injection detection, confidence threshold fallback).
5. **Policy Enforcement (`apps/backend/src/modules/safety/`, `intelligence/decision-registry.ts`):** Deterministic brand policy checks, `OptOutService`, `CustomerOptOut`, and `evaluateActionEligibility`.
6. **TMS Adapter (`apps/backend/src/modules/tms/`):** `TmsClient` with per-tenant rate limiting, exponential backoff retries, `TmsIdempotencyService`, and `TmsReconciliationService`.
7. **Background Processing (`apps/backend/src/modules/jobs/`):** PostgreSQL-backed `BackgroundJobWorker` claiming `ReminderJob` leases, enforcing one-reminder-per-conversation, and running optional outcome sync cycles.
8. **Database & Persistence (`apps/backend/prisma/schema.prisma`):** PostgreSQL with 22 Prisma models, composite/tenant-safe foreign keys, and 6 applied migrations.
9. **ML Services (`ml/src/reroutepilot_ml/`):** FastAPI inference service hosting NDR Classifier (`READY`), Customer Intent Classifier (`READY`), Simulation Recovery Predictor (`READY` in simulation), Simulation LinUCB Bandit (`ACTIVE` in simulation), and 12-step E2E simulator.
10. **Operations Intelligence & Analytics (`apps/backend/src/modules/ops/`, `intelligence/`):** Brand-scoped KPIs (`OpsRepository`), 3-dimension readiness aggregation (`OperatorIntelligenceService`), and shadow decision logging (`DecisionShadowService` with `reward-v3`).
11. **Evaluation Infrastructure (`apps/backend/src/modules/eval/`):** Evaluates the 300-case pilot-pack benchmark via `POST /api/ops/eval/runs` and `npm run eval`.

---

## D. Customer Recovery Workflow
`NDR Ingestion → Shipment Context → Recovery Conversation → Multilingual Intent Extraction → Deterministic Policy Validation → Explicit Confirmation → Idempotent TMS Operation → Persistence → Outcome Tracking`

- **Workflow States:** `NDR_RECEIVED` → `COLLECTING_INFO` → `AWAITING_CONFIRMATION` → `COMPLETED` (or `CANCELLED` / `ESCALATED`).
- **Supported Paths:**
  - **Reattempt (`CUSTOMER_NOT_REACHABLE`, `FUTURE_DELIVERY_REQUESTED`):** Collects date + slot (`MORNING`/`AFTERNOON`/`EVENING`), validates IST window (`today..+3d`, non-Sunday), transitions to `AWAITING_CONFIRMATION`, and executes `SCHEDULE_REATTEMPT` only after confirmation.
  - **Address Correction (`ADDRESS_ISSUE`):** Collects `line1`, `landmark`, `city`, `pincode`, validates pincode serviceability via TMS, requires confirmation, then executes `UPDATE_ADDRESS`.
  - **COD-to-Prepaid (`COD_NOT_READY`):** Verifies brand allows `SWITCH_PAYMENT_MODE`, obtains explicit consent, and executes `SWITCH_PAYMENT_MODE` (or routes to reattempt if declined).
  - **Refusal (`CUSTOMER_REFUSED`):** Requires explicit RTO confirmation before `CONFIRM_RTO`; escalates if brand disallows RTO.
  - **Opt-Out (`STOP`):** Intercepted deterministically before LLM calls; records `CustomerOptOut`, cancels pending reminders, suppresses further automation.
  - **Human Takeover:** Triggered on customer support request or unresolvable edge cases; pauses AI (`isAiPaused = true`), cancels reminders, and creates `HumanTakeover`.
- **Ambiguous Confirmation Handling:** In `COLLECTING_INFO`, vague phrases (`"Yes"`, `"Okay"`, `"Sure"`) never trigger TMS writes. In `AWAITING_CONFIRMATION`, ambiguous replies (`"Maybe"`, `"Not now"`) preserve `AWAITING_CONFIRMATION` and re-prompt confirmation of the already-collected details; explicit confirmations (`"Yes, confirm."`) execute even if the LLM falls back to `CLARIFICATION_REQUIRED` / `UNKNOWN`.

---

## E. Data Model

```mermaid
erDiagram
  Brand ||--o{ BrandConfig : configures
  Brand ||--o{ Customer : owns
  Brand ||--o{ Shipment : ships
  Customer ||--o{ Shipment : receives
  Shipment ||--o{ NdrEvent : triggers
  Shipment ||--o{ Conversation : has
  NdrEvent ||--o{ Conversation : initiates
  Conversation ||--o{ Message : contains
  Conversation ||--|| ConversationState : tracks
  Conversation ||--o{ ReminderJob : schedules
  Conversation ||--o{ HumanTakeover : escalates
  Shipment ||--o{ ShipmentOperation : executes
  Shipment ||--o{ ShipmentTimeline : audits
  Shipment ||--o{ RecoveryOutcomeEvent : records
  Shipment ||--o| RecoveryOutcomeState : summarizes
  Shipment ||--o{ RecoveryDecisionLog : logs
  RecoveryDecisionLog ||--o{ RecoveryRewardEvent : attributes
  EvalRun ||--o{ EvalResult : stores
```

---

## F. AI Architecture and Safety
- **Gemini Structured Output:** `GeminiProvider` uses JSON schema response constraints parsed by `agent.schema.ts` (Zod).
- **AI vs. Backend Authority:** Gemini interprets language and suggests replies; the deterministic backend owns all dates, pincodes, brand permissions, confirmations, opt-outs, and TMS dispatches.
- **Fallback & Safety:** Confidence `< 0.65` or provider errors fall back to `CLARIFICATION_REQUIRED`. Deterministic `STOP` detection runs prior to LLM invocation. Phone numbers are HMAC-SHA256 hashed (`PHONE_HASH_SECRET`) and masked (`****last4`) in APIs/UI/logs.

---

## G. ML Architecture and Readiness
ReRoutePilot exposes three independent readiness dimensions via `GET /diagnostics/readiness` (`readiness_v2`) and `OperatorIntelligenceService`:
- **Simulation & Demonstration:** Recovery Prediction is `READY` (`exp-recovery-sim-v2-seed42`, `LogisticRegression` + `isotonic` calibration, `7,920` terminal simulated records, Test Macro-F1 `0.7236`, ROC-AUC `0.7544`, Brier `0.1454`). LinUCB is `ACTIVE` (`linucb-sim-v2`, `np.linalg.solve`, `alpha=0.35`, `lambda_reg=2.0`, `epsilon=0.05`).
- **Deployment Engineering:** `READY` for both models (SHA-256 artifact/state checksums, health/readiness probes, timeouts/fallbacks, PII-safe logging, `load_safe()` recovery).
- **Operational Promotion:** `PENDING_EXTERNAL_DATA` for both models (`0 / 200` verified `OBSERVED` outcomes for Recovery Prediction; `0 / 100` verified `OBSERVED` decision/reward pairs for LinUCB, where deterministic policy `0.3074` also outperforms LinUCB `0.2573` in stationary simulation).

---

## H. API Architecture
- **Health:** `GET /api/health`, `GET /api/ready`
- **Customer Chat & Demo:** `POST /api/chat/demo/sessions`, `GET /api/chat/conversations/:id`, `POST /api/chat/conversations/:id/messages`, `POST /api/chat/conversations/:id/takeover`, `POST /api/chat/demo/sessions/:id/reset`, `POST /api/chat/demo/recovery-predict`, `GET|POST /api/chat/demo/bandit/*`
- **Operations Console:** `POST /api/ops/auth/{login,logout}`, `GET /api/ops/auth/me`, `GET /api/ops/{overview,analytics,ndr,shipments,conversations,takeovers}`, `GET /api/ops/shipments/:awb`, `POST /api/ops/takeovers/:id/{resolve,resume}`, `GET /api/ops/intelligence/{overview,research}`, `POST /api/ops/intelligence/{recovery/predict,simulation/run,bandit/step,bandit/batch,outcomes/sync,outcomes/import}`, `GET|PUT /api/ops/settings/brands*`, `GET|POST /api/ops/eval/runs*`
- **Webhooks & Internal:** `POST /api/webhooks/carrier/outcomes` (HMAC + timestamp replay window), `POST /api/internal/*` (`INTERNAL_API_TOKEN`)
- **Evaluation API (`EVAL_ENDPOINTS_ENABLED`):** `POST /api/eval/conversations` (`{ awb, tms_api_key }` -> `{ conversation_id, messages: [{ text }] }`) and `POST /api/eval/conversations/:id/messages` (`{ text }` -> `{ messages: [{ text }] }`) drive the live `NdrRescueWorkflowEngine`, `PolicyService`, and idempotent TMS write-back, alongside batch runs via `POST /api/ops/eval/runs` and `npm run eval`.

---

## I. Security and Authorization
- **Customer Tokens:** Scoped HMAC-signed bearer tokens delivered via URL fragment (`#c=...&t=...`), stripped from browser history, kept in memory only.
- **Operator Auth:** Server-side `allowedBrandIds` scoping in `ops.auth.ts`; fails closed in `NODE_ENV=production` if secrets are missing. Development mode uses a configured `OPS_ACCESS_CODE` and is **not** equivalent to enterprise SSO or full RBAC.
- **Idempotency & Webhooks:** Logical idempotency keys on all TMS writes; timing-safe HMAC-SHA256 + 300s replay window on `/api/webhooks/carrier/outcomes`.

---

## J. Deployment Architecture
- **Local Development:** Vite (`:5173`), Express (`:5000`), FastAPI (`:8000`), PostgreSQL (`:5432`).
- **Production Config Templates:** `Dockerfile`, `render.yaml`, and `vercel.json` exist in the repository, **but no public cloud deployment is currently live or verified**.

---

## K. Architecture Trade-offs
1. **Modular Monolith vs. Microservices:** Chosen to preserve transactional consistency across workflow, safety, and operations while isolating Python ML (`:8000`) over HTTP with timeout fallbacks.
2. **PostgreSQL + Prisma:** Strong relational & composite-FK tenant integrity (`Brand` isolation) plus database-backed `ReminderJob` queuing without extra Redis/BullMQ ops overhead.
3. **LLM + Deterministic Policy:** Prevents hallucinated dates, unconfirmed TMS writes, or ignored `STOP` commands.
4. **Strict ML Provenance Separation:** Prevents synthetic simulation metrics from falsely unlocking autonomous production execution.

---

## L. Known Limitations
1. No verified physical carrier `DELIVERED`/`RTO` completion feed (`0` observed terminal outcomes in DB).
2. No live WhatsApp Business API integration (web chat UI only).
3. No enterprise SSO/IdP (dev/demo operator auth only).
4. No live carrier slot-capacity API (deterministic IST window + Sunday exclusion).
5. Operational ML promotion blocked until `>= 200` observed outcomes / `>= 100` decision-reward pairs.
6. No public cloud deployment URL currently live.
