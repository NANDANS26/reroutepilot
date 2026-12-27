# Phase 5 — Recovery Decision Intelligence & Shadow Mode

## 1. Decision Context (`DecisionContextV1`)
Versioned, PII-free context captured strictly at decision time:
`brand_id`, `ndr_reason`, `payment_mode`, `attempt_no`, `customer_intent`, `customer_engaged`, `pincode_prefix2`, `city`, `hour_ist`, `dow_ist`, `previous_actions`, `verified_delivered_history_count`, `verified_rto_history_count`.

## 2. Action Registry (`RecoveryActionCode`)
- `REQUEST_ADDRESS_CONFIRMATION` (requires customer confirmation + `UPDATE_ADDRESS` + pincode check)
- `OFFER_REATTEMPT` (requires customer confirmation + `SCHEDULE_REATTEMPT`)
- `OFFER_DELIVERY_SLOT` (requires customer confirmation + `SCHEDULE_REATTEMPT`; excluded on `CUSTOMER_REFUSED`)
- `OFFER_REDIRECT` (requires customer confirmation + `UPDATE_ADDRESS` + pincode check)
- `REQUEST_PREPAID_CONFIRMATION` (requires customer confirmation + `SWITCH_PAYMENT_MODE` + `payment_mode == COD`)
- `HUMAN_REVIEW` (always eligible fallback)

Deterministic policy filtering (`evaluateActionEligibility`) evaluates brand `allowedActions`, `optedOut`, and `paymentMode` before any bandit scoring, logging explicit `policy_exclusions`.

## 3. Append-Only Decision & Reward Logging (`recovery_decision_logs`, `recovery_reward_events`)
Decomposed reward (`reward-v1`):
- `delivery_reward` (`+1.0` only on verified `DELIVERED`, never on `REATTEMPT_SCHEDULED`)
- `engagement_reward` (`+0.1` on customer engagement)
- `acceptance_reward` (`+0.15` on action acceptance when not `RTO`)
- `avoided_rto_reward` (`+0.3` when verified)
- `operational_cost` & `policy_penalty` (`-1.0` on violation)
- **Customer Silence**: Returns `reward_status = NOT_APPLICABLE_SILENCE` with `total_reward = 0`.

## 4. LinUCB Readiness & Shadow Mode (`POST /recommend/decision`)
- `LinUCBBandit` (`alpha = 0.25`) enforces `min_training_samples = 100`.
- **Current Status**: `NOT_READY` (`0` verified action/reward records).
- **Shadow Mode**: Authoritative deterministic workflow logic always executes. `DecisionShadowService` logs shadow recommendations and policy eligibility comparisons non-blockingly; ML outages or `NOT_READY` responses never alter customer-facing actions.
