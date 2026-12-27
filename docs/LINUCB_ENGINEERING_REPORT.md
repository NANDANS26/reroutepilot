# LinUCB Contextual Decision Bandit Engineering Report

## 1. Executive Summary
- **Operational Deployment Status:** `BLOCKED_BY_EXTERNAL_DEPENDENCY` (`NOT_READY` — `0 / 100` verified `OBSERVED` decision/reward pairs in PostgreSQL).
- **Simulation Learning Status:** `READY_FOR_SIMULATION_ONLY` (`ACTIVE_LEARNING_IN_SIMULATION`, `linucb-sim-v2` persisted in `ml/artifacts/decision/linucb_sim_state.json`).
- **Authoritative Policy Rule:** Deterministic backend rules (`decision-registry.ts`) remain authoritative in all operational workflows. LinUCB never executes TMS operations directly and never bypasses policy exclusions.

## 2. Mathematical & Numerical Hardening (`ml/src/reroutepilot_ml/models/linucb.py`)
- **Disjoint Ridge-Regularized LinUCB:**
  - Feature vector `encode_decision_context_v1(ctx)` is 12-dimensional (6 NDR reasons + `is_cod`, `attempt_scaled`, `customer_engaged`, `hour_norm`, `dow_norm`, `bias`), completely PII-free.
  - Each action arm `a` maintains `A_a = lambda_reg * I_12 + sum(x_t x_t^T)` (`lambda_reg > 0`, default `1.0`) and `b_a = sum(r_t x_t)`.
  - Replaced explicit `np.linalg.inv(A_a)` with `np.linalg.solve(A_a, b_a)` and `np.linalg.solve(A_a, x)` for superior numerical stability, clamping quadratic form `max(0.0, x^T A_a^{-1} x)`.
- **Thread Safety & Provenance Isolation:**
  - Protected `update`, `recommend`, `reset`, and `save` with `threading.Lock()`.
  - Enforced `source_provenance` check in `update()` so `SIMULATED` records raise `ValueError` if passed to an `OBSERVED` bandit instance.
  - Added deterministic `state_digest()` for restart-persistence verification.

## 3. Policy Filtering, Attribution & Reward-v3 Audit
- **Policy-Constrained Action Space:** `evaluateActionEligibility` filters disallowed actions before LinUCB scores candidates (e.g., `OPT_OUT` blocks automated outreach; `PREPAID` excludes `SWITCH_PAYMENT_MODE`; `CUSTOMER_REFUSED` routes to `HUMAN_TAKEOVER` / `NO_ACTION`).
- **12-Step Delayed Reward Attribution (`decision-shadow.service.ts`, `tms-outcome-collector.ts`, `carrier-webhook.routes.ts`, `historical-importer.ts`):**
  - Unexecuted decisions (`executionStatus !== "SUCCEEDED"`) and `FAILED` / `OVERRIDDEN` executions are excluded from bandit reward attribution.
  - `reward-v3`: `DELIVERED` = `+1.0`, `RTO` = `-0.5`, `policyViolation` = `-1.0`, `customerRefused` = `-0.2`, customer silence = `NOT_APPLICABLE_SILENCE (0)`, intermediate states (`REATTEMPT_SCHEDULED`, `CUSTOMER_ENGAGED`, `ACTION_ACCEPTED`) = `PENDING (0)`.
  - Duplicate outcome events are idempotently deduplicated via unique constraints in `RecoveryRewardEvent` and `RecoveryOutcomeEvent`.
  - `TmsOutcomeCollectorService` now also invokes `shadowService.attributeShipmentOutcomeReward` on `ACCEPTED` `DELIVERED`/`RTO` outcomes.

## 4. Offline Simulation Benchmark (`ml/artifacts/research/linucb_experiment_latest.json`)
Across 3 seeds (`42, 43, 44`) with `1,200` decisions/seed (`alpha = 0.20`, `epsilon = 0.05`):
- **Deterministic Policy:** `0.3074 ± 0.0136` avg reward
- **LinUCB (epsilon-greedy):** `0.2844 ± 0.0290` avg reward
- **Random Eligible:** `-0.0818 ± 0.0393` avg reward
- **Policy Violations:** `0` across all seeds.
- **Finding:** LinUCB outperforms random selection by `+0.3662` avg reward, while the stationary deterministic policy leads LinUCB by `+0.0230` due to exploration overhead (`epsilon = 0.05`, UCB bonus). Accordingly, deterministic policy remains authoritative operationally.
