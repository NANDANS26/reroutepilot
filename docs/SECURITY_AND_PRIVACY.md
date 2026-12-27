# ReRoutePilot — Security, Privacy & Policy Enforcement

- **PII & Phone Privacy:** Phone numbers are hashed with keyed HMAC-SHA256 (`PHONE_HASH_SECRET`) and masked (`****last4`) in API responses and UI. ML telemetry logs exclude customer PII.
- **Deterministic Opt-Out (`STOP`):** Intercepted deterministically before LLM calls (`detectDeterministicOptOut`), immediately suppressing automated outreach and persisting `CustomerOptOut`.
- **Confirmation & Scheduling Policy:** Customer confirmation (`AWAITING_CONFIRMATION`) is required before any TMS write-back (`SCHEDULE_REATTEMPT`, `UPDATE_ADDRESS`, `SWITCH_PAYMENT_MODE`, `CONFIRM_RTO`). IST delivery window (`today` to `+3 days`, Sunday excluded) is enforced deterministically.
- **TMS Idempotency:** Every TMS write-back uses a deterministic logical idempotency key (`TmsIdempotencyService`) and lost-response reconciliation (`UNKNOWN` preserved when evidence is inconclusive).
- **Authentication & Authorization:**
  - Customer chat tokens are HMAC-signed, conversation-bound, passed via URL fragment (`#c=...&t=...`), stripped via `history.replaceState`, kept in memory only, and sent via `Authorization: Bearer`.
  - Operations Console sessions bind `allowedBrandIds` server-side from the operator directory (`ops.auth.ts`). Development mode uses `OPS_ACCESS_CODE=<local-OPS_ACCESS_CODE>` and fails closed in production (`NODE_ENV=production`) when secrets are missing. Enterprise SSO/IdP is not yet integrated.
- **Webhook Security:** `/api/webhooks/carrier/outcomes` enforces timing-safe HMAC-SHA256 verification over raw body and a 300s timestamp replay window.
