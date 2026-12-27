# ReRoutePilot — Demo Access Configuration

## Demo Access Code

- **Configured Demo Access Code**: `<local-OPS_ACCESS_CODE>`
- **Backend Wiring**: `apps/backend/src/server.ts` resolves `effectiveOpsAccessCode = env.OPS_ACCESS_CODE ?? (env.NODE_ENV !== "production" ? "<local-OPS_ACCESS_CODE>" : undefined)` and passes it to `createOpsRouter`. `.env.example` documents `OPS_ACCESS_CODE=<local-OPS_ACCESS_CODE>`.
- **Access Screen UI** (`apps/frontend/src/pages/operations/OpsLoginView.tsx`):
  - Visibly displays **Demo access code** / **Use this code: `<local-OPS_ACCESS_CODE>`** with a **Copy** button.
  - Validates empty submission client-side and verifies the submitted code server-side using constant-time comparison (`verifyAccessCodeConstantTime`), rejecting invalid codes with `401 INVALID_CREDENTIALS`.
- **Production Security Boundary**: When `NODE_ENV === "production"`, `/api/ops/auth/login` fails closed (`503 OPS_PRODUCTION_AUTH_REQUIRED`). `<local-OPS_ACCESS_CODE>` is strictly for local development/demo evaluation.
