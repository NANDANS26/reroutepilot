# Model Evaluation Report

## 1. Recovery Prediction (Simulation Benchmark, `seed=42`)
- **Dataset:** `10,500` synthetic shipments -> `7,920` terminal `DELIVERED`/`RTO` records (`4,752` train / `1,584` val / `1,584` test via 5-fold `StratifiedGroupKFold` by `shipment_id`, zero group overlap).
- **Candidate Models (Test Split, `n=1,584`):**
  - `majority_baseline`: Accuracy `0.7083`, Macro-F1 `0.4146`, ROC-AUC `0.5000`, PR-AUC `0.7083`, Brier `0.2917`
  - `deterministic_heuristic`: Accuracy `0.7588`, Macro-F1 `0.6663`
  - `random_forest`: Accuracy `0.7689`, Macro-F1 `0.6989`, ROC-AUC `0.7170`, PR-AUC `0.8081`, Brier `0.1744`
  - `hist_gradient_boosting`: Accuracy `0.8163`, Macro-F1 `0.7243`, ROC-AUC `0.7369`, PR-AUC `0.8348`, Brier `0.1483`
  - `logistic_regression` (selected on validation Macro-F1 `0.7282`): Accuracy `0.8157`, Precision `0.8016`, Recall `0.9831`, Macro-F1 `0.7236`, ROC-AUC `0.7544`, PR-AUC `0.8538`, Brier `0.1454`
- **Calibration (`CalibratedClassifierCV` on Validation Split):**
  - Raw: Val Brier `0.1442` / ECE `0.0207`, Test Brier `0.1454` / ECE `0.0121`
  - Platt (`sigmoid`): Val Brier `0.1442` / ECE `0.0186`, Test Brier `0.1453` / ECE `0.0116`
  - Isotonic (selected): Val Brier `0.1422` / ECE `0.0000`, Test Brier `0.1463` / ECE `0.0056`

## 2. LinUCB Contextual Bandit (Validation-Tuned, `seeds=42,43,44`)
- **Validation Tuning (`seed=41`, 600 steps):** Selected `alpha=0.35`, `lambda_reg=2.0` (`val_linucb_avg_reward = 0.2538`).
- **Test Benchmark (`1,200` decisions/seed, `epsilon=0.05`, `0` policy violations):**
  - Deterministic Policy: `0.3074 ± 0.0136`
  - LinUCB (epsilon-greedy): `0.2573 ± 0.0453`
  - Random Eligible: `-0.0818 ± 0.0393`
- **Interpretation:** LinUCB outperforms random selection by `+0.3391` with zero policy violations, while deterministic rules remain superior operationally (`+0.0501`). Operational deployment remains gated on `>= 100` verified `OBSERVED` decision/reward pairs and OPE.
