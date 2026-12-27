# ReRoutePilot — Live Application Examination

## 1. Environment & Startup Procedure

- **Database**: PostgreSQL Windows service `postgresql-x64-18` (`Running`), database `dellivery_ndr_rescue` at `127.0.0.1:5432`, 6 Prisma migrations applied and up to date.
- **Backend Server**: `npm run dev` / `npm run dev:backend` (`tsx watch src/server.ts`), running at `http://localhost:5000`.
  - Health endpoint verified: `GET http://localhost:5000/api/health` → `200 OK` (`status: "ok"`).
- **Frontend Server**: `npm run dev:frontend` (`vite`), running at `http://localhost:5173`.
  - Proxies `/api` requests to `http://localhost:5000`.
- **Browser Automation**: `@playwright/test` `1.66.1` with Chromium `161.0.8219.4`.

## 2. Examination Scope

- **Public & Customer Routes**: `/`, `/demo`, `/playground`, `/chat`, `/#c=...&t=...`, unknown `404` routes.
- **Operations Console Routes**: `/ops`, `/ops/ndr`, `/ops/shipments`, `/ops/shipments/:awb`, `/ops/conversations`, `/ops/conversations/:id`, `/ops/takeovers`, `/ops/takeovers/:id`, `/ops/intelligence`, `/ops/analytics`, `/ops/testing`, `/ops/settings`.
- **Viewports Inspected**: Desktop (`1440×900`) and Mobile (`390×844`) with horizontal overflow assertions and visual screenshot inspection.
- **Safety Boundaries Preserved**: Guided Demo and Playground ran against `DRY_RUN_DEMO_TMS` (`Simulated TMS operation`) with synthetic shipments (`RP-DEMO-*`). No external carrier shipments were modified.
