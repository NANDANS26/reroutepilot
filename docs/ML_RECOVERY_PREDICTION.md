# ReRoutePilot — Simulation-Trained Recovery Prediction (`exp-recovery-sim-v2-seed42`)

## Training Pipeline & Dataset

- **Script**: `ml/scripts/run_zero_cost_experiments.py` -> `run_recovery_prediction_experiment` (`ml/src/reroutepilot_ml/simulation/recovery_experiment.py`).
- **Dataset Size**: `10,500` synthetic delivery recovery scenarios (`7,920` terminal `DELIVERED`/`RTO` records; `4,752` train / `1,584` validation / `1,584` test via 5-fold `StratifiedGroupKFold` by `shipment_id`).
- **Leakage Prevention**: Zero shipment-group overlap (`train_val = 0`, `train_test = 0`, `val_test = 0`) and strict exclusion of post-outcome fields (`simulated_final_outcome`, `execution_result`, `simulated_reward`, `target`).
- **Artifacts**: `ml/artifacts/recovery/sim_model.joblib` and `ml/artifacts/recovery/sim_metadata.json`.

## Evaluation Results (`provenance = "SIMULATED"`, `operationally_validated = false`)

- **Selected Model**: `logistic_regression` (selected via `val_macro_f1 = 0.7282`)
- **Test Metrics (`n = 1,584`)**:
  - Accuracy: `0.8157`
  - Precision: `0.8016`
  - Recall: `0.9831`
  - Macro-F1: `0.7236`
  - ROC-AUC: `0.7544`
  - PR-AUC: `0.8538`
  - Brier Score: `0.1454` (`calibration_gap = 0.0065`)
  - Confusion Matrix (`[[TN, FP], [FN, TP]]`): `[[189, 273], [19, 1103]]`

## Live Inference & Operational Gate

- **FastAPI Endpoint**: `POST /predict/recovery/simulate` (returns `predicted_outcome`, `recovery_probability`, `model_version`, `model_metadata`, and `feature_explanations`).
- **Product Integration**: Guided Demo (Stage 4), Customer Playground, Testing Lab, and Operations AI Intelligence (`Active — Simulation Trained`).
- **Live Operational Validation**: **Not established** (`0 / 200` verified `OBSERVED` post-action outcomes).
