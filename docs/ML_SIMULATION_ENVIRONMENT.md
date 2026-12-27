# ReRoutePilot — ML Simulation Environment

## Seeded Simulation Engine

- **Generator**: `ml/src/reroutepilot_ml/simulation/recovery_simulator.py` (`GENERATOR_VERSION = "sim-v1.0.0"`).
- **Reproducibility**: All dataset generation (`SimulationConfig(seed=42, n_shipments=10_500)`) and multi-seed LinUCB evaluations (`seeds=(42, 43, 44)`) use deterministic `np.random.default_rng` seeds.
- **Scenarios & Outcomes**: Covers 11 NDR/customer scenarios (`CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `CUSTOMER_UNAVAILABLE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_CORRECTION_REQUESTED`, `PREPAID_CONVERSION_REQUESTED`, `OPT_OUT`, `SILENT`, `HUMAN_SUPPORT_REQUESTED`), 6 recovery actions, and 8 outcome classes (`DELIVERED`, `RTO`, `PENDING`, `CUSTOMER_REFUSED`, `CUSTOMER_OPTED_OUT`, `NO_RESPONSE`, `POLICY_BLOCKED`, `EXECUTION_FAILURE`).

## Provenance & Governance Boundaries

- Every simulated record carries `provenance = "SIMULATED"` and `operationally_validated = false`.
- Operational readiness gates (`200` verified `OBSERVED` post-action outcomes for Recovery Prediction; verified operational reward pairs for LinUCB) strictly ignore `SIMULATED` and `PUBLIC_RESEARCH` (`Cainiao-AI/LaDe`) records.
- **Local Services**:
  - Python ML FastAPI (`uvicorn reroutepilot_ml.inference.app:app --port 8000`)
  - Backend Express API (`ML_SERVICE_URL=http://127.0.0.1:8000`, `http://localhost:5000`)
  - Frontend Vite SPA (`http://localhost:5173`)
