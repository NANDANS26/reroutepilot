# FastAPI Inference Service (`ml/src/reroutepilot_ml/inference/app.py`)

## Start Command (Windows 10)
```powershell
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\uvicorn.exe reroutepilot_ml.inference.app:app --host 127.0.0.1 --port 8001
```

## Endpoints
- `GET /health` -> `200 OK` liveness
- `GET /ready` -> `200 OK` when both `ndr` and `customer_intent` artifacts are loaded (`503` otherwise)
- `POST /predict/ndr` -> Returns `predicted_reason`, `probabilities`, `confidence`, `model_version`, `predicted_at`
- `POST /predict/customer-intent` -> Returns `predicted_intent`, `score`, `top_alternatives`, `requires_clarification`, `detected_script`, `model_version`, `is_calibrated_probability: false`
- `POST /predict/batch` -> Batch predictions for `ndr_items` (`<= 50`) and `intent_items` (`<= 50`)
