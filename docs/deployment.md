# ReRoutePilot — Cloud Deployment Guide

## 1. Selected Cloud Architecture

| Component | Provider | Configuration |
| --- | --- | --- |
| Frontend | **Vercel** | `vercel.json` (Vite static build `apps/frontend/dist`, SPA fallback rewrites, security headers) |
| Backend API | **Render Docker Web Service** | `render.yaml` (`reroutepilot-api`, `Dockerfile`, `GET /api/ready`) |
| Background Worker | **Render Docker Worker** | `render.yaml` (`reroutepilot-worker`, `Dockerfile`, `node apps/backend/dist/worker.js`) |
| Database | **Prisma Postgres** | Managed PostgreSQL 18+ (`prisma migrate deploy`) |
| AI Provider | **Google Gemini** | `gemini-3.5-flash-lite` (`GEMINI_API_KEY`) |
| TMS | **Pilot Sandbox** | `https://d2fx6o52qv8n2b.cloudfront.net` (`TMS_API_KEY`) |

## 2. Deployment Prerequisites & Commands

1. Connect your GitHub repository to **Vercel** (frontend) and **Render** (backend + worker).
2. Provision **Prisma Postgres** and obtain `DATABASE_URL` (and `DIRECT_URL` if using connection pooling; add `directUrl = env("DIRECT_URL")` in `schema.prisma` if your pooler requires direct migration connections).
3. Run forward migrations once from CI or a one-off shell (never concurrently from every container):
   ```bash
   npm run db:migrate:deploy
   ```

## 3. Environment Variables

### Backend & Worker (Render Secret / Env Group — never commit)
- `NODE_ENV=production`
- `PORT=5000`
- `FRONTEND_URL=https://<your-vercel-domain>`
- `CORS_ALLOWED_ORIGINS=https://<your-vercel-domain>` (explicit origins only; `*` is rejected in production)
- `DATABASE_URL=postgresql://...`
- `PHONE_HASH_SECRET`, `CHAT_TOKEN_SECRET`, `INTERNAL_API_TOKEN` (each `>= 32` random chars)
- `DEMO_MODE_ENABLED=false`
- `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`
- `TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net`, `TMS_API_KEY`
- On `reroutepilot-api`: `WORKER_ENABLED=false` (so the dedicated worker service owns background polling)

### Frontend (Vercel)
- `VITE_API_BASE_URL=https://<your-render-api-domain>`
- **Never** add backend secrets (`GEMINI_API_KEY`, `TMS_API_KEY`, `DATABASE_URL`, `*_SECRET`) to Vercel.

## 4. Health, Readiness, Logs & Rollback

- **Liveness**: `GET /api/health`
- **Readiness**: `GET /api/ready` (runs `SELECT 1` against PostgreSQL; returns `503` without leaking DB URLs if unreachable).
- **Worker**: `reroutepilot-worker` drains in-flight jobs gracefully on `SIGTERM`.
- **Rollback**: Redeploy previous Render/Vercel release; database migrations are forward-only (never run `prisma migrate reset`).

## 5. Free-Tier Limitations (Important)

- **Render Free Web Services sleep** after inactivity (~15 min), causing cold-start latency.
- **No free always-on background workers**: Render background workers require a paid plan; scheduled reminders cannot be guaranteed if the worker is stopped or sleeping. *(Do not use artificial traffic-pinging as a production reliability substitute.)*
- **Backups & Pool Limits**: Free/starter database plans may not include automated daily backups or high connection limits; verify your Prisma Postgres plan before production traffic.
- **Operations Console Auth**: Dev `OPS_ACCESS_CODE` fails closed in production until OIDC/SSO/RBAC is integrated.
