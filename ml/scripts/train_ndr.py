"""CLI script to train and evaluate Phase 2 NDR Intelligence models."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from reroutepilot_ml.models.ndr_trainer import load_jsonl_df, train_and_evaluate_ndr_models  # noqa: E402


def main() -> None:
    processed = ROOT / "data" / "processed"
    manifest = json.loads((ROOT / "reports" / "dataset_manifest.json").read_text(encoding="utf-8"))
    fingerprint = manifest["sources"]["ndr_events"]["fingerprint"]

    train_df = load_jsonl_df(processed / "ndr_train.jsonl")
    val_df = load_jsonl_df(processed / "ndr_val.jsonl")
    test_df = load_jsonl_df(processed / "ndr_test.jsonl")

    summary = train_and_evaluate_ndr_models(
        train_df=train_df,
        val_df=val_df,
        test_df=test_df,
        artifacts_dir=ROOT / "artifacts" / "ndr",
        dataset_fingerprint=fingerprint,
        seed=42,
    )
    print("PHASE2_NDR_DONE:", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
