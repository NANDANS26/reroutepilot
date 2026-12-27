"""Check Phase 4 (Recovery) and Phase 5 (Decision Bandit) readiness without fabricating data."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from reroutepilot_ml.models.linucb import LinUCBBandit
from reroutepilot_ml.models.recovery_trainer import train_recovery_target
from reroutepilot_ml.schemas.recovery import RECOVERY_TARGETS


def main() -> None:
    ml_root = Path(__file__).resolve().parents[1]
    recovery_dir = ml_root / "artifacts" / "recovery"
    decision_dir = ml_root / "artifacts" / "decision"
    decision_dir.mkdir(parents=True, exist_ok=True)

    empty_df = pd.DataFrame()
    recovery_reports = {
        target: train_recovery_target(empty_df, target, recovery_dir)
        for target in RECOVERY_TARGETS
    }

    bandit = LinUCBBandit()
    decision_report = {
        "model_version": bandit.model_version,
        "readiness_status": "READY" if bandit.is_ready else "NOT_READY",
        "sample_count": bandit.sample_count,
        "min_training_samples": bandit.min_training_samples,
        "shadow_mode_enforced": True,
        "missing_evidence": [
            "Zero verified historical action/reward records available; LinUCB remains in NOT_READY shadow mode."
        ],
    }
    (decision_dir / "readiness.json").write_text(
        json.dumps(decision_report, indent=2), encoding="utf-8"
    )
    print("READINESS_CHECK_COMPLETE:", json.dumps({"recovery": {k: v["readiness_status"] for k, v in recovery_reports.items()}, "decision": decision_report["readiness_status"]}))


if __name__ == "__main__":
    main()
