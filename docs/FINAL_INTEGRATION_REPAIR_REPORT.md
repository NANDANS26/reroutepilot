# ReRoutePilot — Final Integration Repair Report

## Summary of Defects Fixed

1. **Prisma Demo Customer Upsert Collision (`apps/backend/src/modules/chat/chat.demo.ts`)**:
   - Replaced short 6-hex-char phone seed (`9999${shortTag}`) with collision-resistant UUID-backed `phoneHash` (`demo-session:${brand.id}:${randomUUID()}`), preserved `(brand_id, phone_hash)` uniqueness, added bounded `P2002` conflict recovery (`upsertDemoCustomerSafely`, `upsertBrandSafely`, `upsertBrandConfigSafely`), and wrapped customer + shipment + NDR + timeline creation in `prisma.$transaction`.
2. **Operator Session Persistence & Refresh Artifacts (`apps/frontend/src/app/OpsAuthContext.tsx`, `App.tsx`, `OpsIntelligencePage.tsx`, `OpsLoginView.tsx`)**:
   - Lifted `OpsAuthProvider` to the root `App` component and persisted operator sessions in `sessionStorage` (`reroutepilot_ops_auth_v1`) with automatic brand hydration on reload.
   - Updated `OpsIntelligencePage.tsx` (`handleRefreshResearch` and `load`) so `500` or network errors keep the operator authenticated on `/ops/intelligence` with an inline `Retry` control, while genuine `401` responses expire the session cleanly with an explanation banner on `OpsLoginView`.
3. **Global Route Scroll Reset (`apps/frontend/src/App.tsx`)**:
   - Added `resetDocumentScroll()` triggered via `useEffect` on `pathname` changes, covering link navigation, sidebar navigation, and browser `popstate` (Back/Forward) without breaking internal chat scrolling or hash anchor scrolling.
4. **Guided Demo Reset & Mobile Accessibility (`apps/frontend/src/pages/demo/GuidedDemoPage.tsx`, `apps/frontend/src/layouts/OperationsLayout.tsx`)**:
   - Fixed `handleReset` in `GuidedDemoPage.tsx` to start a fresh demo session (`startNewDemo`) after `resetDemoConversation` deletes the old conversation (eliminating a 404 on reset).
   - Added `aria-label="Sign Out"` to the Operations header `Sign Out` button for mobile accessibility (`< 640px`).
5. **AI Intelligence Readiness Clarity (`apps/frontend/src/pages/operations/OpsIntelligencePage.tsx`)**:
   - Separated **Experimental** status badges (`EXPERIMENTAL MODEL AVAILABLE`, `EVALUATED — UNDERPERFORMS DETERMINISTIC BASELINE`) and evidence counts from **Operational Deployment** (`NOT_READY`) without weakening any readiness gate.
