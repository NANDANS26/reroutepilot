# Recovery Prediction Engineering Report

## 1. Executive Summary
- **Operational Deployment Status:** `BLOCKED_BY_EXTERNAL_DEPENDENCY` (`NOT_READY` — `0 / 200` verified `OBSERVED` post-action `DELIVERED`/`RTO` outcomes).
- **Simulation Training & Inference Status:** `READY_FOR_SIMULATION_ONLY` (`ACTIVE_SIMULATION_TRAINED`, model version `exp-recovery-sim-v2-seed42`).
- **Critical Provenance Rule:** Simulated data (`SIMULATED`) and public research data (`PUBLIC_RESEARCH`) are strictly isolated from `OBSERVED` operational readiness gates and never satisfy the 200-outcome production promotion requirement.

## 2. Dataset & Leakage Controls
- **Simulated Dataset (`ml/data/simulated/recovery_sim_seed42.jsonl`):**
  - Total simulated shipments: `10,500`
  - Terminal labeled records (`DELIVERED` vs `RTO` only): `7,920` (`unique_terminal_shipments = 7,920`)
  - Split via 5-fold `StratifiedGroupKFold` grouped by `shipment_id`:
    - Train: `4,752`
    - Validation: `1,584`
    - Test: `1,584`
  - Verified zero group overlap across `train`/`val`/`test` (`0 / 0 / 0`).
  - Post-outcome fields (`simulated_final_outcome`, `execution_result`, `simulated_reward`, `target`) are explicitly blocked by `FORBIDDEN_POST_OUTCOME_FIELDS`.

## 3. Multi-Algorithm Comparison (Test Split, n = 1,584)
| Model | Accuracy | Precision | Recall | Macro-F1 | ROC-AUC | PR-AUC | Brier Score |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `majority_baseline` | `0.7083` | `0.7083` | `1.0000` | `0.4146` | `0.5000` | `0.7083` | `0.2917` |
| `deterministic_heuristic` | `0.7588` | `0.7855` | `0.9073` | `0.6663` | — | — | — |
| `random_forest` | `0.7689` | `0.8083` | `0.8832` | `0.6989` | `0.7170` | `0.8081` | `0.1744` |
| `hist_gradient_boosting` | `0.8163` | `0.8017` | `0.9840` | `0.7243` | `0.7369` | `0.8348` | `0.1483` |
| `logistic_regression` (selected on val Macro-F1 `0.7282`) | `0.8157` | `0.8016` | `0.9831` | `0.7236` | `0.7544` | `0.8538` | `0.1454` |

## 4. Subgroup Performance (`logistic_regression`, Test Split)
### By NDR Reason
- `ADDRESS_ISSUE` (`n=356`, pos rate `0.8146`): Accuracy `0.8146`, Macro-F1 `0.4489`, ROC-AUC `0.6091`, Brier `0.1486`
- `COD_NOT_READY` (`n=320`, pos rate `0.8063`): Accuracy `0.8063`, Macro-F1 `0.4464`, ROC-AUC `0.6262`, Brier `0.1519`
- `CUSTOMER_NOT_REACHABLE` (`n=404`, pos rate `0.7376`): Accuracy `0.7772`, Macro-F1 `0.6155`, ROC-AUC `0.6190`, Brier `0.1769`
- `CUSTOMER_REFUSED` (`n=135`, pos rate `0.0000`): Accuracy `1.0000`, Macro-F1 `1.0000`, Brier `0.0000`
- `FUTURE_DELIVERY_REQUESTED` (`n=369`, pos rate `0.7480`): Accuracy `0.7995`, Macro-F1 `0.6545`, ROC-AUC `0.6747`, Brier `0.1590`

### By Payment Mode
- `COD` (`n=1,220`, pos rate `0.7230`): Accuracy `0.8238`, Macro-F1 `0.7234`, ROC-AUC `0.7435`, Brier `0.1410`
- `PREPAID` (`n=364`, pos rate `0.6593`): Accuracy `0.7885`, Macro-F1 `0.7210`, ROC-AUC `0.7398`, Brier `0.1639`

## 5. Probability Calibration Evaluation
Using `CalibratedClassifierCV(FrozenEstimator(best_pipe))` fit on the validation split (`n=1,584`):
- **Raw `logistic_regression`**: Val Brier `0.1442` / Val ECE `0.0207`; Test Brier `0.1454` / Test ECE `0.0121`
- **Platt (`sigmoid`)**: Val Brier `0.1442` / Val ECE `0.0186`; Test Brier `0.1453` / Test ECE `0.0116`
- **Isotonic**: Val Brier `0.1422` / Val ECE `0.0000`; Test Brier `0.1463` / Test ECE `0.0056`
- Isotonic calibration was selected on validation Brier improvement (`0.1442 -> 0.1422`) and reduced test 5-bin ECE (`0.0121 -> 0.0056`), while raw probabilities remain close on Brier (`0.1454` vs `0.1463`). Both `is_calibrated_probability` and `calibration_method` are persisted in `sim_metadata.json` and returned by `POST /predict/recovery/simulate`.

## 6. Inference & Telemetry
- `POST /predict/recovery/simulate` loads `ml/artifacts/recovery/sim_model.joblib`, returns `recovery_probability`, `predicted_outcome`, `latency_ms`, `predicted_at`, `is_calibrated_probability`, `calibration_method`, `feature_explanations`, and logs sanitized telemetry (no PII).
- `POST /predict/recovery` enforces the operational readiness gate and returns safe `NOT_READY` fallback (`score: null`) until `>= 200` verified `OBSERVED` outcomes with `>= 20` per class are collected.
