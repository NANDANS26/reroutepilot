# Retraining Guide (Windows 10)

```powershell
# 1. Re-run Phase 1 data audit & grouped splits (never trains on sample_conversations.jsonl)
ml\.venv\Scripts\python.exe ml/scripts/prepare_data.py

# 2. Retrain Phase 2 NDR model (includes val permutation importance)
ml\.venv\Scripts\python.exe ml/scripts/train_ndr.py

# 3. Retrain Phase 3/3.5 Customer Intent model (dev-only selection + calibration check)
ml\.venv\Scripts\python.exe ml/scripts/train_intent.py

# 4. Refresh Phase 4 & 5 readiness artifacts (stays NOT_READY until verified OBSERVED outcomes exist)
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\python.exe ml/scripts/check_readiness.py

# 5. Verify ML tests
$env:PYTHONPATH = "ml/src"
ml\.venv\Scripts\python.exe -m pytest ml/tests -v
```

Update `seed` or add real labelled non-gold chat logs with distinct `template_group_id` and `provenance` metadata in `ml/src/reroutepilot_ml/data/loader.py` before retraining in production.
