# ReRoutePilot — Final Stabilization Report

## Root Causes & Fixes Implemented

1. **Operations Console Request Reliability & Stale-State Guards**:
   - Added a configurable `AbortController` timeout (default `20,000 ms`, `90,000 ms` for full evaluation runs) in `apps/frontend/src/services/api.ts` so failed or stalled requests never leave loading spinners running indefinitely.
   - Added monotonic request-sequence guards (`useRef(0)`), `401` `expireSession` handling, and `onRetry` recovery across `OpsNdrQueuePage`, `OpsShipmentsPage`, `OpsShipmentDetailPage`, `OpsConversationsPage`, `OpsTakeoversPage`, `OpsTestingPage`, and `OpsIntelligencePage`.
   - Added an `<EmptyState>` fallback in `OpsSettingsPage` when no brand configuration detail is selected yet.
2. **Guided Demo & Playground Reset 404 Fix**:
   - `GuidedDemoPage.tsx` and `PlaygroundPage.tsx` previously called `fetchDemoJourney` on a conversation ID that `resetDemoConversation` had just deleted, returning `404 Demo conversation not found.` Both `handleReset` handlers now start a fresh synthetic session (`startNewDemo` / `startScenario`) after deleting the old one.
3. **Prisma Demo Customer Upsert Collision (`chat.demo.ts`)**:
   - Replaced 24-bit `shortTag` phone seeds with UUID-backed `phoneHash`, added bounded `P2002` conflict recovery (`upsertDemoCustomerSafely`, `upsertBrandSafely`, `upsertBrandConfigSafely`), and wrapped customer/shipment/NDR/timeline seeding inside `prisma.$transaction`.
   - Verified with 20 simultaneous + 5 repeated live PostgreSQL demo session creations (`25/25` unique customers, AWBs, and conversations; `0` partial records).
4. **Operator Session Persistence & Refresh Artifacts**:
   - Lifted `OpsAuthProvider` to root `App.tsx`, persisted operator sessions in `sessionStorage` (`reroutepilot_ops_auth_v1`) with brand re-hydration, preserved sessions on `500`/network errors with `Retry`, and expired sessions only on genuine `401` or deliberate `Sign Out`.
5. **Global Route Scroll Reset & Mobile Accessibility**:
   - Added `resetDocumentScroll()` on `pathname` changes in `App.tsx` (including browser Back/Forward) and `aria-label="Sign Out"` on mobile `OperationsLayout.tsx`.
6. **AI Intelligence Readiness Clarity**:
   - Separated experimental badges (`EXPERIMENTAL MODEL AVAILABLE`, `EVALUATED — UNDERPERFORMS DETERMINISTIC BASELINE`) and evidence counts (`0 / 200`, `0` reward pairs) from operational `NOT_READY` gates.
