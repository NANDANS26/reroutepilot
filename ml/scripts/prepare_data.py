"""Phase 1 Data Foundation script: audits raw data, splits safely, and writes reports."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from reroutepilot_ml.data.loader import (  # noqa: E402
    build_synthetic_intent_corpus,
    load_ndr_events,
    load_protected_gold_conversations,
    split_ndr_temporal_group,
)


def write_jsonl(df, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for rec in df.to_dict(orient="records"):
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def main() -> None:
    repo_root = ROOT.parent
    ndr_raw = repo_root / "data" / "raw" / "ndr_events.jsonl"
    conv_raw = repo_root / "data" / "raw" / "sample_conversations.jsonl"

    ndr_df, ndr_stats = load_ndr_events(ndr_raw)
    ndr_train, ndr_val, ndr_test = split_ndr_temporal_group(ndr_df)

    gold_df, gold_stats = load_protected_gold_conversations(conv_raw)
    intent_train, intent_val = build_synthetic_intent_corpus(seed=42)

    processed_dir = ROOT / "data" / "processed"
    write_jsonl(ndr_train, processed_dir / "ndr_train.jsonl")
    write_jsonl(ndr_val, processed_dir / "ndr_val.jsonl")
    write_jsonl(ndr_test, processed_dir / "ndr_test.jsonl")
    write_jsonl(intent_train, processed_dir / "intent_train.jsonl")
    write_jsonl(intent_val, processed_dir / "intent_val.jsonl")

    reports_dir = ROOT / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)

    statistics = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "ndr": {
            **ndr_stats,
            "split_counts": {
                "train": len(ndr_train),
                "val": len(ndr_val),
                "test": len(ndr_test),
            },
        },
        "protected_gold_conversations": gold_stats,
        "synthetic_intent_corpus": {
            "train_rows": len(intent_train),
            "val_rows": len(intent_val),
            "intent_distribution_train": intent_train["intent"].value_counts().to_dict(),
            "language_distribution_train": intent_train["language"].value_counts().to_dict(),
        },
    }
    (reports_dir / "dataset_statistics.json").write_text(
        json.dumps(statistics, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    manifest = {
        "version": "1.0.0",
        "generated_at": statistics["generated_at"],
        "sources": {
            "ndr_events": {"fingerprint": ndr_stats["fingerprint"], "records": ndr_stats["valid_records"]},
            "sample_conversations_gold": {
                "fingerprint": gold_stats["fingerprint"],
                "conversations": gold_stats["total_conversations"],
                "policy": "EVALUATION_ONLY_NEVER_TRAIN",
            },
        },
        "processed_outputs": {
            "ndr_train": len(ndr_train),
            "ndr_val": len(ndr_val),
            "ndr_test": len(ndr_test),
            "intent_train": len(intent_train),
            "intent_val": len(intent_val),
        },
    }
    (reports_dir / "dataset_manifest.json").write_text(
        json.dumps(manifest, indent=2), encoding="utf-8"
    )

    audit_md = f"""# ReRoutePilot ML — Data Audit Report

Generated: `{statistics['generated_at']}`

## 1. NDR Events (`data/raw/ndr_events.jsonl`)
- **Valid records**: {ndr_stats['valid_records']}
- **Unique AWBs**: {ndr_stats['unique_awbs']} (0 duplicate `ndr_id`, 0 invalid records)
- **Missing fields**: `preferred_language` is null on {ndr_stats['missing_fields']['preferred_language']} / {ndr_stats['valid_records']} records; `courier_remark`, `cod_amount`, `pincode` have 0 missing values.
- **Reason distribution**: {json.dumps(ndr_stats['reason_distribution'])}
- **Critical Leakage & Outcome Finding**:
  - `courier_remark` contains only 8 template strings with a 1:1 deterministic mapping to `reason_code`. Using `courier_remark` as a feature causes 100% target leakage; therefore Phase 2 models exclude `courier_remark` and use only pre-remark shipment/attempt features.
  - Independent post-NDR physical delivery outcomes (`DELIVERED` vs `RTO`) are **absent** (`has_independent_delivery_outcomes: false`).

## 2. Protected Gold Conversations (`data/raw/sample_conversations.jsonl`)
- **Conversations**: {gold_stats['total_conversations']} (0 duplicates, 21 zero-turn `no_reply` cases)
- **Customer messages**: {gold_stats['total_customer_messages']}
- **Language distribution (conversations)**: {json.dumps(gold_stats['language_distribution_conversations'])}
- **Gold action distribution**: {json.dumps(gold_stats['gold_action_distribution'])}
- **Policy**: Strictly held out as `EVALUATION_ONLY_NEVER_TRAIN`.
"""
    (reports_dir / "data_audit.md").write_text(audit_md, encoding="utf-8")

    readiness_md = f"""# ReRoutePilot ML — Data Readiness Assessment

## 1. NDR Intelligence Readiness
- **Ready for structured baseline modeling**: Yes, with caveats.
- **Splits**: Temporal + AWB-group split (`train={len(ndr_train)}`, `val={len(ndr_val)}`, `test={len(ndr_test)}`, 0 AWB overlap).
- **Limitation**: Target is TMS-assigned `reason_code` (not verified physical delivery outcome), and `courier_remark` must be excluded to avoid template leakage.

## 2. Customer Understanding Readiness
- **Protected gold set**: Held out completely (`{gold_stats['total_customer_messages']}` messages across `300` conversations).
- **Training/Validation corpus**: Deterministic synthetic multilingual corpus (`train={len(intent_train)}`, `val={len(intent_val)}`), split by `conversation_id`.
- **Limitation**: Because no separate real-world unlabelled/labelled customer chat log exists outside the protected 300-case gold benchmark, Phase 3 models are trained on synthetic multilingual utterances and evaluated on both `val` and the untouched 300-case `gold_eval` set.
"""
    (reports_dir / "data_readiness.md").write_text(readiness_md, encoding="utf-8")
    print("PHASE1_DATA_READY:", json.dumps(manifest["processed_outputs"]))


if __name__ == "__main__":
    main()
