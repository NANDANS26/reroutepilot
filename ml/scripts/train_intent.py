"""CLI script to train and evaluate Phase 3 Customer Understanding models."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from reroutepilot_ml.data.loader import load_protected_gold_conversations  # noqa: E402
from reroutepilot_ml.models.intent_trainer import train_and_evaluate_intent_models  # noqa: E402
from reroutepilot_ml.models.ndr_trainer import load_jsonl_df  # noqa: E402


def main() -> None:
    processed = ROOT / "data" / "processed"
    repo_root = ROOT.parent
    gold_df, gold_stats = load_protected_gold_conversations(
        repo_root / "data" / "raw" / "sample_conversations.jsonl"
    )
    train_df = load_jsonl_df(processed / "intent_train.jsonl")
    val_df = load_jsonl_df(processed / "intent_val.jsonl")

    summary = train_and_evaluate_intent_models(
        train_df=train_df,
        val_df=val_df,
        gold_df=gold_df,
        artifacts_dir=ROOT / "artifacts" / "customer_intent",
        gold_fingerprint=gold_stats["fingerprint"],
        seed=42,
    )
    print("PHASE3_INTENT_DONE:", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
