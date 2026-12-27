# Guided Interactive Demonstration (`/demo`)

## Seven Demonstration Stages
1. **NDR Detection**: Displays synthetic AWB, brand, failure reason, attempt number, payment mode, COD amount, and `SYNTHETIC_DEMO_EVENT` source label.
2. **Recovery Activation**: Shows workflow initiation (`NDR_RECEIVED` -> `COLLECTING_INFO`) from persisted backend state.
3. **Customer Experience**: Embedded free-form message composer plus **Open Customer Experience** link (`/chat#c=<id>&t=<token>`).
4. **AI Intelligence**: Separates AI interpretation (provider, detected language, intent, extracted entities) from deterministic backend authorization (confirmation gate, policy checks).
5. **Recovery Execution**: Displays `ShipmentOperation` status (`SUCCEEDED` / `FAILED` / `UNKNOWN`) and idempotency key.
6. **Shipment Monitoring**: `ShipmentJourneyPanel` renders ordered timeline events (`REATTEMPT_SCHEDULED` != `DELIVERED`).
7. **Business Outcome**: Explicitly marks synthetic action status and `"Awaiting verified delivery outcome"`.

## Session Persistence & Safe Reset
- When `DATABASE_URL` is configured, `DemoChatSessionService` persists synthetic demo shipments (`tenantKeyId: "demo-sandbox-tenant"`), NDRs, conversations, messages, workflow states, operations, and timelines in PostgreSQL, surviving backend restarts. When `DATABASE_URL` is absent (unit tests), it falls back to `InMemoryDemoStore`.
- Refreshing `/demo` preserves `{ conversationId, accessToken }` via URL fragment `#c=...&t=...`.
- `POST /api/chat/demo/conversations/:conversationId/reset` deletes only the scoped synthetic demo session records (`tenantKeyId === "demo-sandbox-tenant"`) inside a transaction and rejects resets (`409 Conflict`) if an operation is `IN_PROGRESS`.
