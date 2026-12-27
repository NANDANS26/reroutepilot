# Synthetic Dataset and End-to-End Simulation Report

## 1. Synthetic Recovery Dataset (`ml/data/simulated/recovery_sim_seed42.jsonl`)
- Generated deterministically by `generate_simulated_recovery_dataset(SimulationConfig(seed=42, n_shipments=10_500))`.
- Conditional domain relationships across NDR reason (`CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `FUTURE_DELIVERY_REQUESTED`, `CUSTOMER_REFUSED`), payment mode (`COD` / `PREPAID`), `cod_amount`, `attempt_no`, `recovery_action`, Sunday constraints, and opt-outs.
- Terminal `DELIVERED` vs `RTO` subset: `7,920` records (`4,752` train / `1,584` val / `1,584` test) with zero `shipment_id` overlap across splits.

## 2. 12-Step End-to-End Simulation (`ml/src/reroutepilot_ml/simulation/e2e_simulation.py`)
- Exposed via `POST /simulation/run` (ML service), `POST /api/ops/intelligence/simulation/run` (Backend), and the **Testing Lab** UI (`OpsTestingPage.tsx`).
- Covers 11 distinct scenarios: `CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `FUTURE_DELIVERY_REQUESTED`, `CUSTOMER_REFUSED`, `OPT_OUT`, `HUMAN_SUPPORT_REQUESTED`, `TMS_FAILURE`, `PENDING`, `DELIVERED`, and `RTO`.
- Every run records `delivery_probability`, `rto_probability`, `eligible_actions`, `linucb_recommended`, `deterministic_baseline`, `authoritative_action`, `simulated_outcome`, `reward_status`, `reward`, and `parameter_updated` with `provenance = "SIMULATED"` and `operationally_validated = false`.
- Synthetic simulation records never increment operational PostgreSQL outcome tables.
