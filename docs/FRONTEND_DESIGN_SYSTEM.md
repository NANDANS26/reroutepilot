# ReRoutePilot — Frontend Design System

## Hybrid Enterprise SaaS Environments

ReRoutePilot uses two coordinated visual environments sharing one typography scale, spacing rhythm, and component vocabulary:

1. **Public & Guided Demo Environment** (`/`, `/demo`, `/playground`)
   - Foundation: Deep navy `#060b16` (`--color-navy-950`)
   - Elevated surfaces: `#0a1122` (`--color-navy-900`) and `slate-900/70`
   - Primary accent: Electric blue `#2563eb` (`--color-brand-primary`)
   - Secondary accent: Restrained cyan `#06b6d4` (`--color-brand-cyan`)
   - Borders: Crisp `slate-800` / `slate-700`

2. **Operations Workspace Environment** (`/ops/*`)
   - Foundation: Soft neutral `#f8fafc` (`bg-slate-50`)
   - Surfaces: Crisp white `#ffffff` with `border-slate-200`
   - Primary text: Dark navy `#0f172a` (`text-slate-900`)
   - Semantic status tokens:
     - **Verified Success**: Emerald (`bg-emerald-50 text-emerald-700 border-emerald-200`)
     - **Pending / Unconfirmed / Simulated**: Amber (`bg-amber-50 text-amber-800 border-amber-200`)
     - **Failed / Blocked / RTO / Opt-Out**: Red (`bg-red-50 text-red-700 border-red-200`)
     - **Active / Scheduled / Info**: Blue (`bg-blue-50 text-blue-700 border-blue-200`)

## Shared UI Primitives (`apps/frontend/src/components/ui/`)

- `Button`: Consistent `sm` / `md` / `lg` sizes with `primary`, `secondary`, `ghost`, `danger`, `darkPrimary`, and `darkSecondary` variants.
- `Badge` & `StatusBadge`: Translates internal backend enums into user-oriented labels without relying on color alone.
- `Dialog`: Built on the native `<dialog>` element (`showModal()`, `aria-labelledby`, `overscroll-behavior: contain`, `Esc` dismissal, and `autoFocus` on Cancel).
- `Pagination`: Consistent server-backed pagination bar.
- `Breadcrumbs`: Contextual hierarchy inside `OperationsLayout`.
- `MetricTile`: Restrained enterprise metric display.
- `StateViews`: Unified `LoadingState`, `EmptyState`, and `ErrorState` (with retry) for both light and dark surfaces.
- `Timeline`: Vertical event timeline for shipment and demo journeys.
- `BarBreakdown`: Horizontal distribution bars for analytics.
- **Responsive Tables**: Semantic `<table>` wrapped in `.table-wrapper` (`overflow: auto`, `container-type: inline-size`, `tabindex="0"`, `role="region"`).
- **Motion**: Opt-in animations gated behind `@media (prefers-reduced-motion: no-preference)`.
