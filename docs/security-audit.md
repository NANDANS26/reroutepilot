# Phase 13 — Security & Secret Audit

## 1. Secret & PII Controls Verified

- `.env` and raw pilot datasets (`data/raw/`, `sample_conversations.jsonl`, `ndr_events.jsonl`, `*.zip`) are excluded via `.gitignore` and `.dockerignore`.
- `.env.example` contains placeholders only; zero real credentials exist in source code, tests, docs, or frontend build outputs (`dist/`).
- Customer phone hashes use keyed HMAC-SHA256 (`PHONE_HASH_SECRET`) scoped by `brandId` via `computePhoneHash`.
- Customer chat tokens use URL-fragment bootstrap (`#c=...&t=...`), scrubbed immediately with `history.replaceState`, held in memory only (no `localStorage`/`sessionStorage`), and transmitted via `Authorization: Bearer`.
- Pino structured logs redact authorization headers, API keys, tokens, phones, and addresses; production `errorHandler` omits stack traces and internal error objects.
- `validateProductionEnv()` rejects placeholder secrets, wildcard CORS (`*`), and `DEMO_MODE_ENABLED=true` in `NODE_ENV=production`.
- `POST /api/ops/login` fails closed in `NODE_ENV=production` for dev access codes; `allowedBrandIds` is never accepted from client requests.

## 2. Dependency Vulnerability Audit (`npm audit`)

Run `npm audit --json` periodically before releases. Never run `npm audit fix --force` blindly.
Any remaining transitive or dev-only advisories are documented in the Phase 13 verification report with their exact scope (dev vs production).
