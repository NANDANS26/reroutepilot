# Frontend Architecture

## Route Architecture (`apps/frontend/src/App.tsx`)
- `/` -> `LandingPage` inside `AppShell` (or `CustomerChatPage` if `#c=...&t=...` fragment is present)
- `/demo` -> `GuidedDemoPage` inside `AppShell` (7-stage interactive demo)
- `/playground` -> `PlaygroundPage` inside `AppShell` (free-form customer chat + AI companion + failure simulation)
- `/chat` -> `CustomerChatPage` (standalone mobile-first web chat)
- `/ops` -> `OperationsConsolePage` inside `AppShell`

## Component Hierarchy
- **Shell**: `apps/frontend/src/layouts/AppShell.tsx` (dark navy `#060b16` / `#0a1122`, electric blue `#2563eb`, cyan `#06b6d4`, responsive sidebar & mobile drawer)
- **Reusable UI Library (`apps/frontend/src/components/ui/`)**: `StatusBadge`, `Button`, `Card`, `MetricCard`, `LoadingSkeleton`, `EmptyState`, `ErrorState`, `ShipmentJourneyPanel`.
- **API Integration**: Typed `apiRequest` wrapper in `apps/frontend/src/services/api.ts`, `chatApi.ts`, and `opsApi.ts`. Tokens are kept in memory or URL fragment (`#c=...&t=...`), never `localStorage`/`sessionStorage`, and no secrets are placed in frontend env vars.
