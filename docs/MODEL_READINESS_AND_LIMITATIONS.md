# Model Readiness and Limitations

## 1. Three-Dimension Readiness Architecture
ReRoutePilot separates model readiness into three independent dimensions exposed by `GET /diagnostics/readiness` (`readiness_v2`) and `GET /api/ops/intelligence/overview` (`readinessDimensions`):

| Model | 1. Simulation & Demonstration | 2. Deployment Engineering | 3. Operational Promotion |
| :--- | :--- | :--- | :--- |
| **Recovery Prediction** | `READY` (**Simulation Ready**, `exp-recovery-sim-v2-seed42`) | `READY` (**Deployment Engineering Ready**) | `PENDING_EXTERNAL_DATA` (**Operational Promotion Pending** — `0 / 200` verified `OBSERVED` outcomes) |
| **LinUCB Bandit** | `ACTIVE` (**Simulation Active**, `linucb-sim-v2`) | `READY` (**Deployment Engineering Ready**) | `PENDING_EXTERNAL_DATA` (**Operational Promotion Pending** — `0 / 100` verified `OBSERVED` pairs & deterministic baseline comparison) |

## 2. Explicit Limitations & External Dependencies
1. **No Real Carrier Delivery Telemetry:** The TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net`) exposes NDR intake and reattempt scheduling, not physical `DELIVERED` or `RTO` completion events.
2. **Reattempts != Deliveries:** `REATTEMPT_SCHEDULED` is never treated as `DELIVERED`.
3. **Simulation Provenance:** All simulation metrics (`exp-recovery-sim-v2-seed42`, `linucb-sim-v2`) are derived from synthetic data and must not be represented as live carrier performance.
4. **Deterministic Authority:** Deterministic rules outperform LinUCB in the stationary benchmark (`0.3074` vs `0.2573`) and remain the sole execution authority.
