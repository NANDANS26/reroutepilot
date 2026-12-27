# Phase 2 — NDR Intelligence Model

## 1. Purpose
Predicts the 5-class `reason_code` from pre-remark shipment and attempt metadata to enrich Operations Console diagnostics without overwriting TMS `reason_code`.

## 2. Training Command
```powershell
ml\.venv\Scripts\python.exe ml/scripts/train_ndr.py
```

## 3. Evaluation Results (Test Set, `N = 300`, Leakage-Free Features)
| Model | Val Acc | Val Macro-F1 | Test Acc | Test Macro-F1 | Train Time |
| --- | --- | --- | --- | --- | --- |
| `logistic_regression` *(selected by val macro-F1)* | 0.2033 | **0.1968** | 0.1967 | 0.1891 | 0.13s |
| `random_forest` (`n_estimators=100`, `max_depth=12`) | 0.2033 | 0.1513 | 0.2533 | 0.2231 | 0.40s |
| `hist_gradient_boosting_fallback` *(CatBoost wheel unavailable)* | 0.2767 | 0.1622 | 0.2767 | 0.1901 | 1.34s |

## 4. Key Limitation
Once the 1:1 `courier_remark` template is excluded to prevent target leakage, `ndr_events.jsonl` exhibits near-uniform random assignment across `brand`/`city`/`pincode`/`cod_amount` (random 5-class baseline = `20%`). Real historical courier/shipment telemetry is required before relying on NDR pre-prediction in production.
