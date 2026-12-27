# ReRoutePilot — Operator Session Persistence & Refresh Behavior

## Root Cause

1. `OpsAuthProvider` was previously mounted only inside the `/ops/*` conditional branch in `App.tsx`, so navigating to `/demo` or `/` and returning unmounted the provider and cleared `auth`.
2. `OpsAuthContext` kept `auth` strictly in React `useState`, so any page reload wiped the session.
3. `OpsIntelligencePage.tsx` swallowed `fetchOpsResearchOverview` errors during initial load and lacked `401` vs `500`/network differentiation on `Refresh Artifacts`.

## Implemented Fix

- **Root-Level `OpsAuthProvider` + `sessionStorage`**: `OpsAuthProvider` now wraps `AppRoutes` at the root of `App.tsx` and persists `{ token, operator }` in `window.sessionStorage` (`reroutepilot_ops_auth_v1`). Reloading `/ops/intelligence` or switching between `/ops/*` and `/demo` preserves the session; deliberate `Sign Out` clears `sessionStorage`.
- **Automatic Brand Re-Hydration**: On reload with a restored token, `OpsAuthProvider` re-fetches `/api/ops/brands` and only expires the session on genuine `401`.
- **Safe `Refresh Artifacts` Error Handling**:
  - `200`: Updates `research` state in place on `/ops/intelligence`.
  - `500` / `503` / Network Error: Preserves `auth`, stays on `/ops/intelligence`, and renders `ErrorState` with a `Retry` button (`handleRefreshResearch`).
  - Genuine `401`: Calls `expireSession(...)`, clears `sessionStorage`, and displays an explicit session-expiration alert on `OpsLoginView`.
