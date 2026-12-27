# ReRoutePilot

**Every delivery deserves a second route.**

An AI-powered Delivery Recovery & Exception Management Platform that helps D2C brands and logistics teams resolve failed Cash-on-Delivery (COD) and prepaid delivery attempts through multilingual customer conversations, deterministic policy validation, controlled TMS write-backs, human takeover workflows, and operational decision support.

![ReRoutePilot Delivery Recovery Flow](docs/assets/animations/reroutepilot-recovery-flow.gif)

[Product Walkthrough](#6-product-walkthrough) · [Architecture (ARCHITECTURE.md)](ARCHITECTURE.md) · [API Documentation](#12-api-documentation) · [AI & ML Architecture](#14-ai-and-ml-architecture) · [Model Readiness](#15-model-readiness) · [Local Setup](#19-local-installation-and-setup) · [Final Acceptance Report](docs/FINAL_ACCEPTANCE_REPORT.md)

---

## 2. Project Overview

First-attempt delivery failures (Non-Delivery Reports, or NDRs) are a major operational cost center for D2C logistics. In the supplied Dellivery pilot context, Dellivery ships for approximately **2,000 D2C brands**, and roughly **18% of COD orders fail their first delivery attempt** due to unreachable buyers, incomplete addresses, buyer unavailability, COD cash unreadiness, or refusal.

Without automated recovery, operations teams manually call buyers or let shipments lapse into costly Return-to-Origin (RTO) cycles. ReRoutePilot automates the recovery loop while enforcing strict deterministic business boundaries: **LLMs and ML models interpret and score; the backend owns every policy decision and TMS mutation.**

---

## 3. Problem Statement

- **Failed COD & Prepaid Attempts:** First-attempt failures stall in carrier hubs when buyers are unavailable or lack cash at the doorstep.
- **Address & Landmark Gaps:** Missing house numbers, landmarks, or pincode mismatches cause repeat failed attempts.
- **Manual Operations Bottleneck:** Calling thousands of failed orders manually does not scale across brands and languages (English, Hindi, Hinglish, Tamil).
- **Unsafe Automation Risk:** Allowing an LLM to write directly to a Transport Management System (TMS) risks invalid dates (e.g., Sundays), duplicate bookings, unauthorized RTOs, or ignored `STOP` opt-outs.

*Note: Business figures above (~2,000 brands, ~18% COD failure rate) come from the assignment pilot brief, distinct from measured synthetic/sandbox test metrics reported below.*

---

## 4. Solution

ReRoutePilot connects five layers into one auditable recovery pipeline:
1. **NDR & Shipment Context Ingestion** from TMS / demo fixtures into PostgreSQL.
2. **Multilingual Customer Engagement** (English, Hindi, Hinglish, Tamil) via a WhatsApp-inspired web chat UI.
3. **Structured AI Interpretation** via Gemini + task-specific ML classifiers (NDR reason, Customer Intent, Recovery Prediction, LinUCB).
4. **Deterministic Policy & TMS Reliability Engine** validating IST date windows (`today` to `+3 days`, Sunday excluded), address serviceability, explicit customer confirmation, `STOP` opt-outs, idempotency keys, and lost-response reconciliation.
5. **Human Takeover & Operations Console** for queue triage, shipment investigation, analytics, AI readiness visibility, and controlled testing.

---

## 5. Key Features

- **NDR Management & Sync:** Paginated TMS NDR ingestion, multi-NDR-per-shipment support, and timeline auditing.
- **Multilingual AI Conversations:** Supports English, Hindi, Hinglish, and Tamil with strict Zod schema validation and safe fallback (`CLARIFICATION_REQUIRED`).
- **Recovery Workflows:** Reattempt date/slot scheduling, address + landmark + pincode correction, COD-to-prepaid consent, refusal handling, and `STOP` opt-out suppression.
- **Human Takeover:** Instant AI pause, pending reminder cancellation, operator queue assignment, and resume/resolve actions.
- **Operations Console (`/ops/*`):** Overview KPIs, NDR Queue, Shipments, Shipment Detail, Conversations, Human Takeovers, AI Intelligence (3-dimension readiness), Analytics, Testing Lab (with 11-scenario 12-step E2E simulator), and Brand Settings.
- **Customer Experiences:** Public Landing (`/`), 7-stage Guided Product Demo (`/demo`), Customer Playground (`/playground`), and standalone Customer Chat (`/chat`).
- **Simulated vs. Operational Provenance:** Strict backend separation between `SIMULATED` demo/testing data and `OBSERVED` carrier telemetry. *(Live WhatsApp Business API dispatch is not provisioned; customer chat runs as a WhatsApp-style web application.)*

---

## 6. Product Walkthrough

### Public & Guided Experiences
| Landing Page (`/`) | Guided Product Demo (`/demo`) |
| :---: | :---: |
| ![Landing Desktop](docs/assets/screenshots/final-acceptance/01-landing-desktop.png) | ![Guided Demo](docs/assets/screenshots/final-acceptance/02-demo-stage1-desktop.png) |

| Customer Playground (`/playground`) | Customer Chat Mobile (`/chat`) |
| :---: | :---: |
| ![Customer Playground](docs/assets/screenshots/final-acceptance/03-playground-desktop.png) | ![Customer Chat Mobile](docs/assets/screenshots/final-acceptance/04-customer-chat-mobile.png) |

### Operations Console (`/ops/*`)
| Operations Overview (`/ops`) | AI Intelligence (`/ops/intelligence`) |
| :---: | :---: |
| ![Operations Overview](docs/assets/screenshots/final-acceptance/05-ops-overview-desktop.png) | ![AI Intelligence](docs/assets/screenshots/final-acceptance/11-ops-intelligence-desktop.png) |

| Analytics (`/ops/analytics`) | Testing Lab (`/ops/testing`) |
| :---: | :---: |
| ![Analytics](docs/assets/screenshots/final-acceptance/12-ops-analytics-desktop.png) | ![Testing Lab](docs/assets/screenshots/final-acceptance/13-ops-testing-desktop.png) |

---

## 7. System Architecture

```mermaid
flowchart LR
  UI["React + Vite Frontend (:5173)"] -->|"REST + Bearer Auth (/api)"| API["Node.js + Express Backend (:5000)"]
  API -->|"Prisma ORM"| DB["PostgreSQL (:5432)"]
  API -->|"Structured JSON NLU"| GEM["Google Gemini API"]
  API -->|"HTTP + Timeout Fallback"| ML["Python FastAPI ML Service (:8000)"]
  API -->|"Idempotent REST + Rate Limit"| TMS["TMS Sandbox API"]
  WRK["BackgroundJobWorker"] -->|"Claim Leases / Sync Outcomes"| DB
  WRK -->|"Poll Shipments"| TMS
```

---

## 8. End-to-End Workflow

```mermaid
sequenceDiagram
  participant T as TMS / Demo Fixture
  participant B as Backend Policy & Workflow
  participant A as Gemini + ML Service
  participant C as Customer Web Chat
  T->>B: 1. NDR Event Ingested (NDR_OPEN)
  B->>C: 2. Initial Recovery Message Sent
  C->>B: 3. Customer Reply (EN / HI / Hinglish / TA)
  B->>A: 4. Extract Intent, Date/Slot, Address, Language
  A-->>B: 5. Structured JSON (Advisory Only)
  B->>B: 6. Deterministic Policy + IST Window + Confirmation Check
  B->>T: 7. Idempotent TMS Write (Simulated in Demo / Sandbox)
  T-->>B: 8. Operation Accepted (REATTEMPT_SCHEDULED != DELIVERED)
  Note over B,T: 9. Physical DELIVERED / RTO awaits verified carrier webhook or TMS scan
```

---

## 9. Technical Stack

| Layer | Technology & Verified Version |
| :--- | :--- |
| **Frontend** | React `^19.0.0`, TypeScript `^5.8.2`, Vite `^6.2.1`, Tailwind CSS `^4.0.14`, Lucide React `^1.96.0` |
| **Backend** | Node.js `>=20.0.0`, Express `^4.21.2`, TypeScript `^5.8.2`, Zod `^4.6.7`, Pino `^9.6.0` |
| **Database & ORM** | PostgreSQL, Prisma `^6.5.0` (`@prisma/client ^6.5.0`) |
| **ML Service** | Python (`3.13`), FastAPI, Uvicorn, scikit-learn `1.10.0`, NumPy, Pandas, Joblib |
| **AI Provider** | Google Gemini REST (`gemini-3.5-flash-lite` configurable via `GEMINI_MODEL`) |
| **Testing & QA** | Vitest (`^3.0.9` backend, `^5.1.2` frontend), Supertest `^7.0.0`, Pytest `9.2.0`, Playwright `^1.66.1`, ESLint `^9.22.0` |

---

## 10. Repository Structure

```text
accio/
├── apps/
│   ├── backend/          # Express API, Prisma schema & migrations, modules (agent, chat, eval, intelligence, jobs, ml, ndr, ops, safety, tms, workflow)
│   └── frontend/         # React + Vite SPA (public, demo, playground, chat, ops pages)
├── ml/
│   ├── artifacts/        # Saved NDR, Customer Intent, Recovery Prediction, and LinUCB artifacts
│   ├── data/             # Simulated & public_research datasets
│   ├── scripts/          # Reproducible experiment runner (run_zero_cost_experiments.py)
│   ├── src/reroutepilot_ml/  # FastAPI inference app, trainers, LinUCB, simulator, scheduling
│   └── tests/            # Pytest suite (25 tests)
├── e2e/                  # Playwright E2E suite (reroutepilot.spec.ts)
├── docs/                 # Architecture, API, ML, security, deployment, and acceptance reports + screenshots
└── scripts/              # Dev orchestration (dev.mjs)
```

---

## 11. Backend Architecture

The backend is structured as a modular monolith in `apps/backend/src/modules/`:
- `workflow/` — Authoritative NDR state machine (`NdrRescueWorkflowEngine`), IST date/slot validators, address serviceability checks.
- `agent/` — `AgentOrchestrator`, Gemini provider, prompt builder, Zod schema validation, deterministic `STOP` pre-hook.
- `tms/` — `TmsClient`, rate limiter, retry with exponential backoff, idempotency keys, lost-response reconciliation.
- `intelligence/` — `OperatorIntelligenceService`, `DecisionShadowService` (`reward-v3`), `RecoveryOutcomeService`, `TmsOutcomeCollectorService`, `HistoricalOutcomeImporter`, `carrier-webhook.routes.ts`.
- `ops/` — Operator authentication (`ops.auth.ts`), brand-scoped queries (`ops.repository.ts`), analytics, and settings.
- `jobs/` — PostgreSQL-backed `BackgroundJobWorker` with lease recovery and reminder cancellation.
- `eval/` — 300-case conversation evaluation harness (`POST /api/ops/eval/runs` and `npm run eval`).

---

## 12. API Documentation

See [docs/API_REFERENCE.md](docs/API_REFERENCE.md) and [ARCHITECTURE.md](ARCHITECTURE.md#h-api-architecture) for full contracts. Key endpoints:

| Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health`, `/api/ready` | Public | Backend liveness and PostgreSQL readiness |
| `POST` | `/api/chat/demo/sessions` | Public (Demo) | Create synthetic demo shipment + scoped token |
| `POST` | `/api/chat/conversations/:id/messages` | Customer Bearer | Process customer turn through workflow & AI |
| `POST` | `/api/eval/conversations` | TMS API Key (`EVAL_ENDPOINTS_ENABLED`) | Start evaluation conversation for an AWB |
| `POST` | `/api/eval/conversations/:id/messages` | Eval (`EVAL_ENDPOINTS_ENABLED`) | Process evaluation turn through workflow & TMS |
| `GET` / `POST` | `/api/ops/eval/runs` | Operator Bearer | List and trigger 300-case evaluation runs |
| `GET` | `/api/ops/overview`, `/api/ops/analytics` | Operator Bearer | Brand-scoped KPIs and unique-shipment analytics |
| `GET` | `/api/ops/intelligence/overview` | Operator Bearer | 3-dimension readiness & decision explainability |
| `POST` | `/api/ops/intelligence/simulation/run` | Operator Bearer | Run 12-step 11-scenario E2E ML simulation |
| `POST` | `/api/webhooks/carrier/outcomes` | HMAC + Timestamp | Verified carrier outcome ingestion |
| `GET` | `http://127.0.0.1:8000/diagnostics/readiness` | Local ML | 3-dimension ML readiness (`readiness_v2`) |

---

## 13. Database Design

PostgreSQL schema (`apps/backend/prisma/schema.prisma`, `6` applied migrations) models:
- Core domain: `Brand`, `BrandConfig`, `Customer` (HMAC `phoneHash` + `phoneLast4`), `Shipment`, `NdrEvent`, `Conversation`, `Message`, `ConversationState`, `ShipmentOperation`, `ShipmentTimeline`.
- Safety & operations: `CustomerOptOut`, `ReminderJob`, `HumanTakeover`, `EvalRun`, `EvalResult`.
- Intelligence & provenance: `RecoveryOutcomeEvent`, `RecoveryOutcomeState`, `OutcomeIngestionError`, `RecoveryDecisionLog`, `RecoveryRewardEvent`, `DeliveryHoliday`, `DeliverySlotCapacity`, `DeliverySlotBooking`.

---

## 14. AI and ML Architecture

See [docs/ML_ARCHITECTURE.md](docs/ML_ARCHITECTURE.md) and [docs/MODEL_EVALUATION_REPORT.md](docs/MODEL_EVALUATION_REPORT.md).
- **NDR Classifier & Customer Intent Classifier:** Active (`READY`) for reason & multilingual intent classification (499 gold customer utterances strictly held out).
- **Recovery Prediction (`exp-recovery-sim-v2-seed42`):** Simulation-trained `LogisticRegression` + `isotonic` calibration on `7,920` terminal simulated records (`4,752` train / `1,584` val / `1,584` test, `StratifiedGroupKFold`, zero leakage). Test metrics: Accuracy `0.8157`, Precision `0.8016`, Recall `0.9831`, Macro-F1 `0.7236`, ROC-AUC `0.7544`, PR-AUC `0.8538`, Brier `0.1454`.
- **LinUCB Contextual Bandit (`linucb-sim-v2`):** Disjoint ridge-regularized LinUCB (`np.linalg.solve`, `alpha=0.35`, `lambda_reg=2.0`, `epsilon=0.05`). Benchmark (`seeds=42,43,44`): Deterministic `0.3074 ± 0.0136`, LinUCB `0.2573 ± 0.0453`, Random `-0.0818 ± 0.0393`, `0` policy violations. Deterministic policy remains authoritative.

---

## 15. Model Readiness

ReRoutePilot separates model readiness into three independent dimensions ([docs/MODEL_READINESS_AND_LIMITATIONS.md](docs/MODEL_READINESS_AND_LIMITATIONS.md)):

| Model | Simulation & Demonstration | Deployment Engineering | Operational Promotion |
| :--- | :--- | :--- | :--- |
| **Recovery Prediction** | `READY` (**Simulation Ready**) | `READY` (**Deployment Engineering Ready**) | `PENDING_EXTERNAL_DATA` (`0 / 200` verified `OBSERVED` outcomes) |
| **LinUCB Bandit** | `ACTIVE` (**Simulation Active**) | `READY` (**Deployment Engineering Ready**) | `PENDING_EXTERNAL_DATA` (`0 / 100` verified `OBSERVED` pairs & baseline comparison) |

---

## 16. Data Sources and Datasets

See [docs/DATA_AND_DATASETS.md](docs/DATA_AND_DATASETS.md). Pilot-pack files (`ndr_events.jsonl` — 2,000 events; `sample_conversations.jsonl` — 300 conversations / 499 customer utterances), synthetic simulation (`recovery_sim_seed42.jsonl` — 10,500 scenarios), and LaDe public research (`500` rows) are strictly separated from `OBSERVED` operational tables and never satisfy operational promotion gates.

---

## 17. Security, Privacy, and Policy Enforcement

See [docs/SECURITY_AND_PRIVACY.md](docs/SECURITY_AND_PRIVACY.md). Enforces keyed HMAC-SHA256 phone hashing, masked phone display (`****last4`), PII-free ML telemetry, fragment-based customer bearer tokens (`#c=...&t=...`), deterministic `STOP` opt-out suppression, IST scheduling rules, TMS idempotency keys, and server-side brand scoping.

---

## 18. Environment Configuration

Copy `.env.example` to `.env` (never commit `.env` or real secrets):
- `DATABASE_URL` — PostgreSQL connection string (`postgresql://USER:PASSWORD@localhost:5432/dellivery_ndr_rescue`)
- `PHONE_HASH_SECRET`, `CHAT_TOKEN_SECRET`, `OPS_AUTH_SECRET` — Server-side HMAC secrets
- `OPS_ACCESS_CODE` — Local dev/demo operator access code (set a unique local value in `.env`; disabled when `NODE_ENV=production`)
- `GEMINI_API_KEY`, `GEMINI_MODEL` — Gemini NLU configuration (server-side only)
- `TMS_BASE_URL`, `TMS_API_KEY` — TMS sandbox URL (`https://d2fx6o52qv8n2b.cloudfront.net`) and key (server-side only)
- `ML_SERVICE_URL`, `ML_SERVICE_TIMEOUT_MS` — Python ML endpoint (`http://127.0.0.1:8000`)
- `VITE_API_BASE_URL` — Frontend-safe optional API base URL (leave empty in local dev to use Vite proxy)

---

### Feature Implementation Status

| Capability | Status | Notes |
| :--- | :--- | :--- |
| **Multilingual NDR Workflow & Deterministic Policy** | Implemented and verified | Enforces IST window, Sunday exclusion, confirmation, and `STOP` opt-outs |
| **Customer Chat (`/demo`, `/playground`, `/chat`)** | Implemented and verified | WhatsApp-inspired web chat; live WABA dispatch is not provisioned |
| **Operations Console (`/ops/*`) & Analytics** | Implemented and verified | Brand-scoped KPIs, shipments, takeovers, AI Intelligence, Testing Lab |
| **NDR & Customer Intent Classifiers** | Implemented and verified | `READY` on FastAPI (`:8000`) |
| **Recovery Prediction & LinUCB Bandit** | Demo/simulation only | `READY` / `ACTIVE` in simulation; operational promotion `PENDING_EXTERNAL_DATA` (`0/200` & `0/100`) |
| **TMS Sandbox Integration** | Implemented but limited | Health & dry-run verified; no physical carrier `DELIVERED`/`RTO` webhooks |
| **Public Cloud Deployment & Enterprise SSO** | Awaiting external integration | `Dockerfile`, `render.yaml`, `vercel.json` present; no live public URL deployed |

### AI Usage Log

- **Where Gemini is used:** `AgentOrchestrator` (`apps/backend/src/modules/agent/`) calls Google Gemini (`generateStructuredJson`) for multilingual intent detection, entity extraction (dates, slots, address, landmark, pincode, prepaid consent), and response drafting.
- **Deterministic Backend Authority:** All date/slot validation, pincode serviceability, brand permissions, confirmation gates, `STOP` opt-out enforcement, and TMS write-backs are controlled exclusively by deterministic backend code (`NdrRescueWorkflowEngine`, `PolicyService`).
- **Validation & Fallback:** Every LLM response is validated with Zod (`agent.schema.ts`). If confidence `< 0.65` or Gemini is unavailable, the engine falls back to `CLARIFICATION_REQUIRED` without executing TMS writes.
- **What AI Does Not Do:** Neither Gemini nor the ML models can directly call TMS endpoints, bypass `STOP` opt-outs, or execute autonomous operational decisions.
- **ML Models:** NDR & Intent classifiers are `READY`; Recovery Prediction (`exp-recovery-sim-v2-seed42`) and LinUCB (`linucb-sim-v2`) remain simulation-trained and blocked from operational promotion until verified carrier outcome telemetry is collected.

---

## 19. Local Installation and Setup

```powershell
# 1. Install Node.js workspace dependencies (Node >= 20)
npm install

# 2. Generate Prisma client and apply migrations
npm run db:generate
npm run db:migrate:deploy

# 3. Create Python virtual environment and install ML dependencies
python -m venv ml\.venv
ml\.venv\Scripts\pip install -r ml\requirements.txt

# 4. Run reproducible ML training & evaluation artifacts
$env:PYTHONPATH="ml/src"; ml\.venv\Scripts\python.exe ml\scripts\run_zero_cost_experiments.py
```

---

## 20. Running the Application

Start the three services:
```powershell
# Terminal 1: Python ML Service (port 8000)
$env:PYTHONPATH="ml/src"; ml\.venv\Scripts\python.exe -m uvicorn reroutepilot_ml.inference.app:app --host 127.0.0.1 --port 8000

# Terminal 2: Backend API (port 5000)
npm run dev:backend

# Terminal 3: Frontend Vite App (port 5173)
npm run dev:frontend
```
- Frontend & Guided Demo: `http://localhost:5173` (`/demo`, `/playground`, `/chat`)
- Operations Console: `http://localhost:5173/ops` (sign in using the `OPS_ACCESS_CODE` configured in your local `.env`; no default secret is published here)
- ML Diagnostics: `http://127.0.0.1:8000/diagnostics/readiness`

---

## 21. Testing and Evaluation

See [docs/TESTING_AND_EVALUATION.md](docs/TESTING_AND_EVALUATION.md). Verified suite results:
- **Python ML (`pytest ml/tests -v`):** `25 passed, 0 failed` (exit code `0`)
- **Backend (`npm run test --workspace=@dellivery/backend`):** `179 passed` across `16` files (exit code `0`)
- **Frontend (`npm run test --workspace=@dellivery/frontend`):** `8 passed` across `3` files (exit code `0`)
- **Playwright E2E (`npx.cmd playwright test`):** `5 passed, 0 failed` (exit code `0`)
- **Typecheck / Lint / Build / DB Validate:** All passed (exit code `0`)

---

## 22. TMS Integration

Integrates with the Dellivery TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net`) using `TmsClient` (per-tenant rate limiting, exponential backoff retries, timeout handling, and `TmsIdempotencyService`). Sandbox health (`GET /health` -> `200 {"ok":true}`) and dry-run/reliability tests are verified; the sandbox does not emit post-action physical delivery completions.

---

## 23. Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the service topology, health/readiness probes, and `Dockerfile` / `render.yaml` / `vercel.json` templates. Public cloud deployment has not been executed in this environment.

---

## 24. Known Limitations

1. **No Live Physical Carrier Delivery Telemetry:** Operational promotion gates remain `PENDING_EXTERNAL_DATA` (`0 / 200` outcomes, `0 / 100` decision/reward pairs).
2. **Web Chat vs. Live WABA:** Customer chat is a WhatsApp-style web application; live WhatsApp Business API credentials are not configured.
3. **Development Operator Auth:** Uses local `.env` `OPS_ACCESS_CODE` in development; fails closed in production; enterprise SSO/IdP is not integrated.
4. **Carrier Slot Capacity:** Scheduling enforces IST windows and Sunday exclusion; live carrier slot capacity API is not available.

---

## 25. Roadmap

- **Completed:** Core NDR workflows, multilingual Gemini + ML classifiers, TMS reliability engine, PostgreSQL persistence, Operations Console, 3-dimension readiness gates, 12-step E2E simulator, and full test/E2E coverage.
- **Future Work:** Live WABA webhook integration, carrier physical delivery webhook onboarding, operational ML promotion once `>= 200` verified outcomes are collected, and enterprise SSO.

---

## 26. Troubleshooting

- **PostgreSQL connection refused (`127.0.0.1:5432`):** Ensure Windows service `postgresql-x64-18` is running and `.env` `DATABASE_URL` matches.
- **ML `503` in Testing Lab / Demo:** Ensure Uvicorn is running on port `8000` with `PYTHONPATH=ml/src` and artifacts exist under `ml/artifacts/`.
- **Prisma client errors:** Run `npm run db:generate` and `npx prisma migrate status --schema=apps/backend/prisma/schema.prisma`.

---

## 27. Contribution and Development Guidelines

Follow the modular-monolith boundaries in `apps/backend/src/modules/`, keep deterministic policy authoritative over ML/LLM outputs, never mix `SIMULATED` and `OBSERVED` provenance, and run `npm run typecheck`, `npm run lint`, `npm test`, `pytest ml/tests`, and `npx playwright test` before submitting changes.

---

## 28. License and Acknowledgements

No `LICENSE` file is currently present in this repository. Built using the Dellivery pilot pack (`ndr_events.jsonl`, `sample_conversations.jsonl`), scikit-learn, FastAPI, Express, Prisma, React, Vite, Tailwind CSS, and Google Gemini.

---

## 29. Final Project Status

- **Implemented & Tested:** Full-stack platform, conversation state machine, safety/privacy controls, TMS reliability layer, 3-dimension ML readiness, and 12-step E2E simulation (`25` Python + `179` Backend + `8` Frontend + `5` Playwright E2E tests passing).
- **Simulated:** Recovery Prediction (`exp-recovery-sim-v2-seed42`) and LinUCB (`linucb-sim-v2`) training, calibration, and offline benchmarking.
- **Pending External Evidence:** Live physical `DELIVERED`/`RTO` carrier outcomes for operational ML promotion, live WABA dispatch, and public cloud deployment.
