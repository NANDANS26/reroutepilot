# ReRoutePilot — Final Demo Runbook

## Prerequisites

- Node.js 20+ and npm
- PostgreSQL 18 (`postgresql-x64-18` running on `127.0.0.1:5432`)
- Python 3.13 virtual environment in `ml/.venv`

## Environment & Database Setup

1. Configure `.env` locally (never commit secrets; set `DATABASE_URL`, `OPS_AUTH_SECRET`, `OPS_ACCESS_CODE`, `CHAT_TOKEN_SECRET`, `PHONE_HASH_SECRET`, and optional `GEMINI_API_KEY`).
2. Validate schema and apply migrations:
   ```powershell
   npm run db:validate
   npx prisma migrate deploy --schema apps/backend/prisma/schema.prisma
   ```

## Starting the Application

1. **Backend** (`http://localhost:5000`):
   ```powershell
   npm run dev:backend
   ```
2. **Frontend** (`http://localhost:5173`):
   ```powershell
   npm run dev:frontend
   ```
3. **Python ML Service (optional local inference)**:
   ```powershell
   $env:PYTHONPATH="ml/src"
   ml\.venv\Scripts\uvicorn reroutepilot_ml.inference.app:app --port 8000
   ```

## Running the Demonstration

- **Guided Demo (`/demo`)**: Open `http://localhost:5173/demo` to step through the 7-stage synthetic recovery journey, test customer replies, and hand off to `/chat`. All TMS operations are clearly labeled `Simulated TMS operation`.
- **Customer Playground (`/playground`)**: Open `http://localhost:5173/playground` to test scenarios, `STOP` opt-out, and simulated TMS failure modes.
- **Operations Console (`/ops`)**: Open `http://localhost:5173/ops`, enter the local demo access code `<local-OPS_ACCESS_CODE>`, and explore Overview, NDR Queue, Shipments, Conversations, Human Takeovers, AI Intelligence (`Research & Simulation Lab`), Analytics, Testing Lab, and Settings.

## Running Evaluation & Regression Suites

```powershell
$env:PYTHONPATH="ml/src"
ml\.venv\Scripts\python.exe -m pytest ml/tests -v
npm run typecheck
npm run lint
npm run build
npm test
npx.cmd playwright test
```
