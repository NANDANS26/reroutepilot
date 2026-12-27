# ReRoutePilot — Safety, Privacy & Security Controls

- **Phone Privacy**: Customer phone numbers are hashed with keyed HMAC-SHA256 (`PHONE_HASH_SECRET`) scoped by `brandId` (`computePhoneHash`).
- **PII Masking**: `buildMinimizedPromptContext` and `maskSensitivePatterns` strip raw phone numbers, emails, and secrets before prompts reach Gemini.
- **Logging Restrictions**: Pino structured logging redacts `Authorization`, API keys, tokens, phones, and addresses; production `errorHandler` hides stack traces and internal DB errors.
- **STOP Opt-Out**: `detectDeterministicOptOut` intercepts `STOP` / opt-out commands before the LLM, persists `CustomerOptOut` (`ACTIVE`), cancels pending `ReminderJob` records, and blocks further automated outreach.
- **No Prohibited Promises**: `PolicyService` blocks unauthorized refund, discount, cashback, waiver, or guaranteed-delivery promises in outbound messages.
- **Human Takeover**: `HumanTakeoverService` pauses AI automation immediately; resolving a takeover does **not** auto-resume AI — an explicit operator resume call is required.
- **Authentication & CORS**:
  - Customer chat tokens use `#c=...&t=...` fragment bootstrap, scrubbed immediately via `history.replaceState`, stored in memory only (`Referrer-Policy: no-referrer`).
  - `validateProductionEnv()` rejects placeholder secrets, `DEMO_MODE_ENABLED=true`, and wildcard `*` CORS in `NODE_ENV=production`.
  - Dev `OPS_ACCESS_CODE` login fails closed in `NODE_ENV=production`; enterprise OIDC/SSO/RBAC is required for production `/ops` access.
