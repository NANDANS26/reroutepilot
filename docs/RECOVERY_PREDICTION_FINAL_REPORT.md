# Recovery Prediction Final Report

## 1. Three-Dimension Readiness Status
- **Simulation & Demonstration:** `READY` (**Simulation Ready**, `exp-recovery-sim-v2-seed42`)
- **Deployment Engineering:** `READY` (**Deployment Engineering Ready** — env-driven config, SHA-256 artifact checksum verified, health/readiness probes, timeouts/fallbacks, PII-safe logging)
- **Operational Promotion:** `PENDING_EXTERNAL_DATA` (**Operational Promotion Pending** — `0 / 200` verified `OBSERVED` post-action `DELIVERED`/`RTO` outcomes)

## 2. Dataset & Leakage Controls
- Source: `ml/src/reroutepilot_ml/simulation/recovery_simulator.py` (`seed=42`, `10,500` synthetic shipments -> `7,920` terminal `DELIVERED`/`RTO` records).
- Split: 5-fold `StratifiedGroupKFold` grouped by `shipment_id`: Train `4,752`, Validation `1,584`, Test `1,584` (`0` overlap).
- Leakage guard: `FORBIDDEN_POST_OUTCOME_FIELDS` (`simulated_final_outcome`, `execution_result`, `simulated_reward`, `target`) explicitly excluded.

## 3. Model Comparison (Test Split, `n=1,584`)
| Model | Accuracy | Precision | Recall | Macro-F1 | ROC-AUC | PR-AUC | Brier |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `majority_baseline` | `0.7083` | `0.7083` | `1.0000` | `0.4146` | `0.5000` | `0.7083` | `0.2917` |
| `deterministic_heuristic` | `0.7588` | `0.7855` | `0.9073` | `0.6663` | — | — | — |
| `random_forest` | `0.7689` | `0.8083` | `0.8832` | `0.6989` | `0.7170` | `0.8081` | `0.1744` |
| `hist_gradient_boosting` | `0.8163` | `0.8017` | `0.9840` | `0.7243` | `0.7369` | `0.8348` | `0.1483` |
| `logistic_regression` (selected on val Macro-F1 `0.7282`) | `0.8157` | `0.8016` | `0.9831` | `0.7236` | `0.7544` | `0.8538` | `0.1454` |

## 4. Calibration & Artifact Provenance
- Validation calibration (`CalibratedClassifierCV(FrozenEstimator(best_pipe))`):
  - Raw: Val Brier `0.1442` / ECE `0.0207`; Test Brier `0.1454` / ECE `0.0121`
  - Platt (`sigmoid`): Val Brier `0.1442` / ECE `0.0186`; Test Brier `0.1453` / ECE `0.0116`
  - Isotonic (adopted): Val Brier `0.1422` / ECE `0.0000`; Test Brier `0.1463` / ECE `0.0056`
- Inference (`POST /predict/recovery/simulate`) validates finite probabilities in `[0, 1]`, returns `delivery_probability`, `rto_probability`, `latency_ms`, `predicted_at`, `uncertainty_note`, and logs PII-free telemetry.
