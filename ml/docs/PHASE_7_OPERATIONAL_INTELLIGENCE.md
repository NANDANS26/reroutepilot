# Phase 7 — Operator Intelligence, Analytics & Explainability

## 1. Overview
Provides an authenticated, brand-scoped Operational Intelligence workspace in the ReRoutePilot Operations Console (`Intelligence` tab in `OperationsConsolePage.tsx`, backed by `GET /api/ops/intelligence/overview` and `OperatorIntelligenceService`).

## 2. Genuine Data & Non-Fabrication Guarantees
- **Operational Overview**: Aggregates persisted `ndr_events`, `shipments`, `conversations`, `conversation_states`, `customer_opt_outs`, and `recovery_outcome_states` in PostgreSQL. `REATTEMPT_SCHEDULED` is never labeled as `DELIVERED`.
- **Phase 4 Recovery Intelligence**: Displays `NOT_READY` status, `0` training size, and explicit missing evidence when verified `OBSERVED` post-action outcomes are absent — never placeholder charts or scores.
- **Phase 5 Decision Intelligence (`reward-v2`)**: Tracks logged decisions, executed actions (`executed_action`), human overrides (`human_overridden`), shadow recommendations, and non-double-counted delayed reward attribution (`@@unique([decision_id, reward_version])`). Missing/unknown outcomes yield `PENDING` (`0` reward); customer silence yields `NOT_APPLICABLE_SILENCE` (`0` reward).
- **Phase 6 Scheduling Intelligence**: Reports `DETERMINISTIC_PREFERENCE_ONLY`, mandatory TMS validation, and `unknownCapacityCount` without ever displaying unknown capacity as available.
- **Explainability & PII Safety**: `explainabilityLog` returns server-side paginated decision audit rows with `awb`, recommended vs authoritative vs executed action, `selectionReason`, PII-free `influencingSignals` (`ndr_reason`, `payment_mode`, `attempt_no`, `customer_engaged`, `pincode_prefix2`, `city`), `modelVersion`, and outcome verification status.
