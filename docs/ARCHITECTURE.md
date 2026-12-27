# ReRoutePilot — System Architecture

## 1. Modular Monolith Overview

ReRoutePilot is structured as a modular monolith separating the React SPA frontend (`apps/frontend`) from the Express + Prisma backend (`apps/backend`), with clear domain module boundaries and a dedicated persistent background worker entrypoint (`apps/backend/src/worker.ts`).

```mermaid
flowchart LR
  Customer["Customer Browser (/)"] -->|HTTPS + #c=&t= Fragment -> Bearer| FE["Frontend SPA (React/Vite)"]
  Operator["Ops Staff (/ops)"] -->|HTTPS + Ops Bearer| FE
  FE -->|REST /api/*| API["Backend API (Express: server.ts)"]
  API --> Agent["AgentOrchestrator (Gemini responseSchema)"]
  API --> Workflow["NdrRescueWorkflowEngine"]
  API --> Safety["Safety: PolicyService & OptOutService"]
  API --> Takeover["HumanTakeoverService"]
  Workflow --> TMS["TMS Client (Rate Limit, Retry, Idempotency, Recon)"]
  TMS -->|HTTPS + Bearer + Idempotency-Key| ExtTMS["Pilot TMS Sandbox"]
  API --> DB[("PostgreSQL (Prisma 6)")]
  Worker["Background Worker (worker.ts)"] -->|FOR UPDATE SKIP LOCKED| DB
```

## 2. Backend Module Boundaries (`apps/backend/src/modules/`)

| Module | Responsibility | Key Files |
| --- | --- | --- |
| `tms` | HTTP client, per-key rate limiter (`30 req/min`), retry/backoff, `Idempotency-Key` store, `UNKNOWN` reconciliation | `tms.client.ts`, `tms.idempotency.ts`, `tms.reconciliation.ts` |
| `ndr` | Paginated NDR sync (`50/page`), Zod normalization, `(tenantKeyId, awb)` shipment upserts, HMAC phone lookup | `ndr.sync.ts`, `ndr.normalizer.ts` |
| `agent` | Gemini REST provider (`responseSchema`), prompt builder, PII masking, Zod strict output validation, safe fallback | `gemini.provider.ts`, `agent.orchestrator.ts`, `agent.schema.ts` |
| `workflow` | Persistent state machine, IST date/slot & pincode validators, customer confirmation gating, TMS dispatch | `workflow.engine.ts`, `validators/*.ts` |
| `safety` | `STOP` opt-out suppression, refund/discount promise blocking, metadata/log redaction | `optOut.service.ts`, `policy.service.ts` |
| `takeover` | Human escalation lifecycle (`REQUESTED` -> `ASSIGNED` -> `RESOLVED`), explicit AI pause & manual resume | `takeover.service.ts`, `takeover.routes.ts` |
| `jobs` | Atomic `ReminderJob` claiming (`FOR UPDATE SKIP LOCKED`), lease expiration recovery, at-most-one reminder | `jobs.repository.ts`, `reminder.service.ts`, `worker.ts` |
| `chat` | Customer fragment-token auth (`CHAT_TOKEN_SECRET`), web chat API, synthetic demo mode (disabled in prod) | `chat.routes.ts`, `chat.auth.ts`, `demo.service.ts` |
| `ops` | Overview KPIs, IST analytics, shipments, conversations, takeovers, versioned `BrandConfig`, dev-only auth | `ops.routes.ts`, `ops.service.ts`, `ops.auth.ts` |
| `eval` | 300-case JSONL loader, gold mapping, isolated runner, 9 TMS reliability scenarios, cost calculator | `eval.loader.ts`, `eval.runner.ts`, `eval.tms.ts` |

## 3. Request Lifecycle & Deterministic Control

```mermaid
sequenceDiagram
  participant C as Customer Web Chat
  participant W as WorkflowEngine
  participant S as OptOut & Policy
  participant A as AgentOrchestrator (Gemini)
  participant T as TmsIdempotencyService

  C->>W: POST /api/chat/conversations/:id/messages
  W->>S: Check STOP / active opt-out / human takeover
  alt Opted Out or AI Paused
    W-->>C: Safe suppression / human takeover notice (no AI/TMS call)
  else Active Automation
    W->>A: Minimized PII-masked context + untrusted customer message
    A-->>W: Strict Zod-validated AgentStructuredOutput (or safe fallback)
    W->>W: Deterministic IST date/slot/address/brand-policy validation
    alt Confirmation Required
      W-->>C: Ask explicit confirmation (no TMS write)
    else Confirmed
      W->>T: Execute with deterministic Idempotency-Key
      T-->>W: SUCCEEDED / FAILED / UNKNOWN
      W-->>C: Reply reflecting verified outcome only
    end
  end
```

## 4. Authentication, Authorization & Error Handling

- **Customer Chat**: HMAC-SHA256 tokens (`#c=<id>&t=<token>`) scrubbed via `history.replaceState` and kept in browser memory only.
- **Operations Console**: Dev/demo `OPS_ACCESS_CODE` fails closed in `NODE_ENV=production`; `allowedBrandIds` is always bound server-side.
- **Internal Routes**: `/api/internal/*` requires `INTERNAL_API_TOKEN` (`timingSafeEqual`).
- **Errors**: Global `errorHandler` returns structured `{ success: false, error: { code, message }, meta: { requestId, timestamp } }` and strips stack traces and internal details in production.

## 5. Deployment Topology

- **Vercel**: Hosts `apps/frontend/dist` with `vercel.json` SPA rewrites (`/ops`, `/` -> `/index.html`).
- **Render Docker Web Service**: Runs `node apps/backend/dist/server.js`, health-checked via `GET /api/ready` (`SELECT 1`).
- **Render Docker Worker**: Runs `node apps/backend/dist/worker.js` with graceful `SIGTERM` drain.
- **Prisma Postgres**: Hosts the 16 relational tables and 4 forward migrations.
