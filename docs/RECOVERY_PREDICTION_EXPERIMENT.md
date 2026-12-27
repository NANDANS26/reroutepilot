# ReRoutePilot — Recovery Prediction Experiment (`exp-recovery-sim-v2-seed42`)

## Target & Leakage Prevention

- **Target**: `P(DELIVERED | shipment_context, ndr_context, recovery_action)` among terminal `DELIVERED` / `RTO` outcomes (`598` terminal records out of `800` simulated shipments, seed `42`; `432` `DELIVERED`, `166` `RTO`).
- **Split Isolation**: 5-fold `StratifiedGroupKFold` by `shipment_id` (`358` train / `120` validation / `120` test) with verified zero group overlap (`shipment_group_overlap_train_val = 0`, `shipment_group_overlap_train_test = 0`, `shipment_group_overlap_val_test = 0`).
- **Pre-Outcome Features Only**: `brand`, `ndr_reason`, `payment_mode`, `city`, `pincode_prefix2`, `recovery_action`, `cod_amount`, `attempt_no`, `prior_event_count`, `hour_ist`, `dow_ist`. Post-outcome fields (`post_outcome_fields_excluded = true`) are strictly excluded.

## Experimental Metrics (`provenance = "SIMULATED"`, `operationally_validated = false`)

- **Majority Baseline**: Accuracy `0.7167`, Macro-F1 `0.4175`, ROC-AUC `0.5000`, PR-AUC `0.7167`, Brier `0.2833` (`val_macro_f1 = 0.4203`).
- **Logistic Regression (Selected via `val_macro_f1`)**: Accuracy `0.8250`, Precision `0.8037`, Recall `1.0000`, Macro-F1 `0.7222`, ROC-AUC `0.6265`, PR-AUC `0.7532`, Brier `0.1559`, Calibration Gap `0.0090`.
- **Limitations**: Trained exclusively on synthetic `SIMULATED` data; does not satisfy the `200` verified `OBSERVED` outcomes operational readiness gate.
