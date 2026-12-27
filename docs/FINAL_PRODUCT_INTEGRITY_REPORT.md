# ReRoutePilot — Final Product Integrity Report

## 1. Misleading Product Claims & Capacity Wording Corrected

- **Demo / Customer Chat Operation Confirmation (`apps/backend/src/modules/chat/chat.service.ts`)**:
  - Replaced `"Your delivery update has been verified and saved."` with:
    - Demo (`tenantKeyId === "demo-sandbox-tenant"`): `"Your delivery preference was recorded in this demonstration. No live carrier update was made."`
    - Non-demo TMS request: `"Your delivery request was accepted by the TMS. Carrier execution and physical delivery are pending confirmation."`
- **Carrier Slot Capacity Wording (`apps/frontend/src/components/chat/CustomerChatExperience.tsx`)**:
  - Replaced `"Slot capacity verified by carrier upon dispatch"` with `"Requested slot passes scheduling rules. Carrier capacity has not yet been confirmed."`

## 2. Dashboard Metric Reconciliation (Overview vs Analytics)

- **Why earlier report numbers (`329 / 9 / 19`) differed from later screenshots (`459 / 11 / 29` and `463 / 11 / 29`)**:
  - Each Playwright E2E run executes `POST /api/chat/demo/sessions` across Guided Demo (`/demo`), Playground (`/playground`), Customer Chat (`/chat`), and Testing Lab (`/ops/testing`), persisting new synthetic `DEMO_APPAREL` shipments, NDR events, and human takeovers in PostgreSQL (`dellivery_ndr_rescue`).
  - On the **same database snapshot** (`PrismaOpsRepository.getOverviewMetrics` vs `PrismaOpsRepository.getAnalytics`), Overview and Analytics agree 100%:
    - `totalNdrShipments`: `463` (Overview) = `463` (Analytics) (`459` at the time `05-ops-overview-desktop.png` and `12-ops-analytics-desktop.png` were captured before `/ops/testing` created 4 more synthetic sessions)
    - `reattemptsScheduled`: `11` (Overview) = `11` (Analytics)
    - `physicallyDelivered`: `0` (Overview) = `0` (Analytics) (`verifiedDeliveryRatePercent: 0`)
    - `pendingHumanTakeovers` (`29`, active takeovers) / `humanTakeoverCount` (`29`, total takeovers, `6.3%` rate)
- **Provenance Distinction**: Scheduled reattempts (`11`) never count as physical deliveries (`0`); all local demo records are tagged `tenantKeyId = "demo-sandbox-tenant"` / `SYNTHETIC_DEMO_EVENT`.

## 3. ML Readiness & Simulation vs Operational Labels

- **Recovery Prediction (`exp-recovery-sim-v2-seed42`)**: Labeled **`Active — Simulation Trained`** (`10,500` synthetic scenarios; `Probability is a model estimate, not a guaranteed delivery outcome`) with **`Live operational validation: Not established (0 / 200 verified observed outcomes)`** (`Operational deployment: Not Ready`).
- **LinUCB Decision Bandit (`linucb-sim-v2`)**: Labeled **`Active — Learning in Simulation`** (`Deterministic baseline currently outperforms LinUCB in average reward; deterministic rules remain authoritative`) with **`Live operational validation: Not established (0 verified operational decision/reward pairs)`** (`Operational deployment: Not Ready`).
