# Data Preparation & Leakage Prevention

## 1. Command
```powershell
ml\.venv\Scripts\python.exe ml/scripts/prepare_data.py
```

## 2. Splitting Strategy
- **NDR (`2,000` records)**: Sorted chronologically by `attempted_at` and grouped by `awb` (`70%` train = `1,400`, `15%` val = `300`, `15%` test = `300`, `0` AWB overlap).
- **Customer Intent**:
  - Training/validation uses a deterministic, seed-controlled synthetic multilingual corpus (`seed=42`, `361` train / `91` val), split by `conversation_id` (`GroupShuffleSplit`).
  - `data/raw/sample_conversations.jsonl` (`300` conversations, `499` customer messages) is held out strictly for final evaluation (`EVALUATION_ONLY_NEVER_TRAIN`).

## 3. Outputs
- `ml/data/processed/*.jsonl`
- `ml/reports/data_audit.md`, `data_readiness.md`, `dataset_statistics.json`, `dataset_manifest.json`
