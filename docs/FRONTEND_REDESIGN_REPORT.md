# ReRoutePilot — Complete Frontend Replacement Report

## 1. New Frontend Architecture

The frontend in `apps/frontend/src/` was replaced from the ground up with a unified React + TypeScript + Vite + Tailwind v4 architecture:

- `app/`: `router.tsx` (parameterized route matching & query helpers), `OpsAuthContext.tsx` (in-memory operator session & brand scope)
- `components/ui/`: `Button`, `Badge`/`StatusBadge`, `Dialog` (native `<dialog>` modal), `Pagination`, `Breadcrumbs`, `MetricTile`, `StateViews`, `Timeline`, `BarBreakdown`
- `layouts/`: `PublicLayout.tsx` (dark navy `#060b16`) and `OperationsLayout.tsx` (light enterprise `#f8fafc` with 3-group collapsible sidebar, Global AWB Search, brand selector, and mobile drawer)
- `pages/public/`: `LandingPage.tsx`, `CustomerChatPage.tsx`
- `pages/demo/`: `GuidedDemoPage.tsx`, `PlaygroundPage.tsx`
- `pages/operations/`: `OpsLoginView.tsx`, `OpsOverviewPage.tsx`, `OpsNdrQueuePage.tsx`, `OpsShipmentsPage.tsx`, `OpsShipmentDetailPage.tsx`, `OpsConversationsPage.tsx`, `OpsTakeoversPage.tsx`, `OpsTakeoverDetailPage.tsx`, `OpsIntelligencePage.tsx`, `OpsAnalyticsPage.tsx`, `OpsTestingPage.tsx`, `OpsSettingsPage.tsx`

## 2. Obsolete Frontend Elements Removed

- `layouts/AppShell.tsx`
- `pages/LandingPage.tsx`, `pages/GuidedDemoPage.tsx`, `pages/PlaygroundPage.tsx`, `pages/CustomerChatPage.tsx`, `pages/OperationsConsolePage.tsx`
- `components/ops/*` (9 monolithic tab views)
- `components/chat/*` (7 legacy chat subcomponents)
- `components/ui/Card.tsx`, `components/ui/ShipmentJourneyPanel.tsx`, `components/LoadingState.tsx`

## 3. Honesty & Safety Boundaries Preserved

- **TMS dry-run**: Displayed as `Simulated TMS operation` in `/demo` and `/playground`.
- **Delivery outcomes**: `verifiedDeliveryRatePercent === null` renders `"Delivery rate pending verification"` instead of fabricated numbers; scheduled reattempts are never counted as delivered.
- **ML readiness**: `Recovery Prediction` and `LinUCB Decision Bandit` remain `NOT_READY`; `Scheduling` displays `Preference-based scheduling`.
- **Customer chat**: Described as a web chat interface (no live WhatsApp Business API integration claimed). Tokens are extracted from `#c=...&t=...`, cleared immediately from the URL, kept in memory only, and sent via `Authorization: Bearer`.

## 4. Known Issues & Limitations

- Visual browser screenshot verification was not performed in this session.
- `apps/backend/tests/phase9_12_journeys.test.ts` has 3 pre-existing date-sensitive tests sending `"Tomorrow evening"` which resolve to Sunday when executed on a Saturday, triggering the backend's Sunday-exclusion policy.
- Production operator authentication requires an external identity provider; local development uses `OpsLoginView` with server-side brand scope resolution.
