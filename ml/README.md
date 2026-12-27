# ReRoutePilot ML Workspace (`ml/`)

Lightweight, CPU-first Machine Learning workspace for **ReRoutePilot** (Phases 1–3: Data Foundation, NDR Intelligence, and Customer Understanding), designed for 4 GB RAM Windows 10 environments without PyTorch or GPU dependencies.

## Directory Layout

- `configs/` — Reproducible training configurations
- `data/` — Processed splits (`ndr_train/val/test.jsonl`, `intent_train/val.jsonl`, gitignored)
- `scripts/` — CLI entrypoints (`prepare_data.py`, `train_ndr.py`, `train_intent.py`)
- `src/reroutepilot_ml/` — Data loaders, text utilities, trainers, Pydantic schemas, FastAPI app
- `artifacts/` — Saved `.joblib` models, feature schemas, label mappings, and metrics (gitignored)
- `reports/` — `data_audit.md`, `data_readiness.md`, `dataset_statistics.json`, `dataset_manifest.json`
- `tests/` — `pytest` suite (`test_ml_pipeline.py`)
- `docs/` — Complete ML engineering documentation

## Quickstart (Windows 10)

```powershell
# 1. Create and activate venv (one-time)
python -m venv ml/.venv
ml\.venv\Scripts\python.exe -m pip install -r ml/requirements.txt

# 2. Prepare data & audit reports (Phase 1)
ml\.venv\Scripts\python.exe ml/scripts/prepare_data.py

# 3. Train & evaluate NDR Intelligence models (Phase 2)
ml\.venv\Scripts\python.exe ml/scripts/train_ndr.py

# 4. Train & evaluate Customer Understanding models (Phase 3)
ml\.venv\Scripts\python.exe ml/scripts/train_intent.py

# 5. Run ML test suite
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\python.exe -m pytest ml/tests -v

# 6. Run FastAPI inference service locally (port 8001)
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\uvicorn.exe reroutepilot_ml.inference.app:app --host 127.0.0.1 --port 8001
```
