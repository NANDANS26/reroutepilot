"""Phase 4: Recovery prediction model readiness & leakage-safe CPU baseline trainer."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

from reroutepilot_ml.schemas.recovery import RECOVERY_TARGETS, RecoveryTargetName

MIN_OBSERVED_SAMPLES = 200
MIN_CLASS_COUNT = 20

RECOVERY_CATEGORICAL_FEATURES = [
    "brand",
    "reason_code",
    "payment_mode",
    "city",
    "pincode_prefix2",
    "action_attempted",
]
RECOVERY_NUMERIC_FEATURES = ["cod_amount", "attempt_no", "prior_event_count"]
RECOVERY_ALL_FEATURES = RECOVERY_CATEGORICAL_FEATURES + RECOVERY_NUMERIC_FEATURES


@dataclass
class RecoveryReadinessReport:
    readiness_status: str  # "READY" | "NOT_READY"
    observed_verified_count: int
    unverified_count: int
    conflicting_count: int
    positive_count: int
    negative_count: int
    missing_required_classes: List[str]
    missing_evidence: List[str]


def check_recovery_readiness(
    df: pd.DataFrame,
    target: RecoveryTargetName,
    min_samples: int = MIN_OBSERVED_SAMPLES,
    min_class_count: int = MIN_CLASS_COUNT,
) -> RecoveryReadinessReport:
    missing: List[str] = []
    if df.empty:
        return RecoveryReadinessReport(
            readiness_status="NOT_READY",
            observed_verified_count=0,
            unverified_count=0,
            conflicting_count=0,
            positive_count=0,
            negative_count=0,
            missing_required_classes=["0", "1"],
            missing_evidence=[
                f"Zero OBSERVED verified records for target {target}.",
                f"Minimum required: {min_samples} verified OBSERVED records with >= {min_class_count} positives and >= {min_class_count} negatives.",
                "ndr_events.jsonl and sample_conversations.jsonl lack verified post-action DELIVERED/RTO outcomes.",
            ],
        )

    unverified_count = int((df["verification_status"] == "UNVERIFIED").sum())
    conflicting_count = int((df["verification_status"] == "CONFLICTING").sum())
    verified_obs = df[
        (df["provenance"] == "OBSERVED") & (df["verification_status"] == "VERIFIED")
    ]
    n_obs = len(verified_obs)
    pos = int((verified_obs["label"] == 1).sum()) if n_obs else 0
    neg = int((verified_obs["label"] == 0).sum()) if n_obs else 0

    missing_classes: List[str] = []
    if pos < min_class_count:
        missing_classes.append("1")
        missing.append(f"Insufficient positive class count: {pos} < {min_class_count}.")
    if neg < min_class_count:
        missing_classes.append("0")
        missing.append(f"Insufficient negative class count: {neg} < {min_class_count}.")
    if n_obs < min_samples:
        missing.append(
            f"Insufficient OBSERVED verified samples for {target}: {n_obs} < {min_samples}."
        )

    return RecoveryReadinessReport(
        readiness_status="READY" if not missing else "NOT_READY",
        observed_verified_count=n_obs,
        unverified_count=unverified_count,
        conflicting_count=conflicting_count,
        positive_count=pos,
        negative_count=neg,
        missing_required_classes=missing_classes,
        missing_evidence=missing,
    )


def _build_preprocessor() -> ColumnTransformer:
    return ColumnTransformer(
        transformers=[
            (
                "cat",
                OneHotEncoder(handle_unknown="ignore", sparse_output=False),
                RECOVERY_CATEGORICAL_FEATURES,
            ),
            ("num", SimpleImputer(strategy="median"), RECOVERY_NUMERIC_FEATURES),
        ]
    )


def train_recovery_target(
    df: pd.DataFrame,
    target: RecoveryTargetName,
    artifacts_dir: Path,
    seed: int = 42,
    dataset_version: str = "recovery-v1",
) -> Dict[str, Any]:
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    readiness = check_recovery_readiness(df, target)

    if readiness.readiness_status != "READY":
        payload = {
            "target": target,
            "readiness_status": "NOT_READY",
            "observed_verified_count": readiness.observed_verified_count,
            "eligible_training_count": readiness.observed_verified_count,
            "unverified_count": readiness.unverified_count,
            "conflicting_count": readiness.conflicting_count,
            "class_distribution": {"0": readiness.negative_count, "1": readiness.positive_count},
            "positive_count": readiness.positive_count,
            "negative_count": readiness.negative_count,
            "missing_required_classes": readiness.missing_required_classes,
            "missing_evidence": readiness.missing_evidence,
            "dataset_version": dataset_version,
            "checked_at": datetime.now(timezone.utc).isoformat(),
            "note": "No recovery model trained; insufficient verified OBSERVED outcomes.",
        }
        (artifacts_dir / f"{target.lower()}_readiness.json").write_text(
            json.dumps(payload, indent=2), encoding="utf-8"
        )
        return payload

    verified = (
        df[(df["provenance"] == "OBSERVED") & (df["verification_status"] == "VERIFIED")]
        .sort_values("prediction_timestamp")
        .reset_index(drop=True)
    )

    splitter = GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=seed)
    train_idx, test_idx = next(splitter.split(verified, verified["label"], verified["shipment_id"]))
    train_df = verified.iloc[train_idx]
    test_df = verified.iloc[test_idx]

    X_train, y_train = train_df[RECOVERY_ALL_FEATURES], train_df["label"].to_numpy()
    X_test, y_test = test_df[RECOVERY_ALL_FEATURES], test_df["label"].to_numpy()

    candidates: Dict[str, Any] = {
        "majority_baseline": DummyClassifier(strategy="most_frequent"),
        "logistic_regression": Pipeline(
            [
                ("pre", _build_preprocessor()),
                ("clf", LogisticRegression(max_iter=1000, class_weight="balanced", random_state=seed)),
            ]
        ),
        "random_forest": Pipeline(
            [
                ("pre", _build_preprocessor()),
                ("clf", RandomForestClassifier(n_estimators=100, class_weight="balanced", random_state=seed, n_jobs=1)),
            ]
        ),
        "hist_gradient_boosting": Pipeline(
            [
                ("pre", _build_preprocessor()),
                ("clf", HistGradientBoostingClassifier(max_iter=80, random_state=seed)),
            ]
        ),
    }

    results: Dict[str, Any] = {}
    best_name = "logistic_regression"
    best_f1 = -1.0
    best_model: Any = None

    for name, model in candidates.items():
        model.fit(X_train, y_train)
        preds = model.predict(X_test)
        probs = model.predict_proba(X_test)[:, 1]
        macro_f1 = round(float(f1_score(y_test, preds, average="macro", zero_division=0)), 4)
        pr_auc = round(float(average_precision_score(y_test, probs)), 4)
        roc_auc = (
            round(float(roc_auc_score(y_test, probs)), 4)
            if len(np.unique(y_test)) > 1
            else None
        )
        brier = round(float(brier_score_loss(y_test, probs)), 4)

        results[name] = {
            "accuracy": round(float(accuracy_score(y_test, preds)), 4),
            "precision": round(float(precision_score(y_test, preds, zero_division=0)), 4),
            "recall": round(float(recall_score(y_test, preds, zero_division=0)), 4),
            "macro_f1": macro_f1,
            "pr_auc": pr_auc,
            "roc_auc": roc_auc,
            "brier_score": brier,
            "confusion_matrix": confusion_matrix(y_test, preds, labels=[0, 1]).tolist(),
        }
        if name != "majority_baseline" and macro_f1 > best_f1:
            best_f1 = macro_f1
            best_name = name
            best_model = model

    model_version = f"recovery-{target.lower()}-{best_name}-v1.0.0"
    joblib.dump(best_model, artifacts_dir / f"{target.lower()}_model.joblib")
    summary = {
        "target": target,
        "readiness_status": "READY",
        "selected_model": best_name,
        "model_version": model_version,
        "dataset_version": dataset_version,
        "train_count": int(len(train_df)),
        "test_count": int(len(test_df)),
        "class_balance_positive_rate": round(float(y_train.mean()), 4),
        "is_calibrated_probability": False,
        "models": results,
        "trained_at": datetime.now(timezone.utc).isoformat(),
    }
    (artifacts_dir / f"{target.lower()}_readiness.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return summary


def inspect_all_recovery_readiness(artifacts_dir: Path) -> Dict[str, Any]:
    reports: Dict[str, Any] = {}
    for target in RECOVERY_TARGETS:
        path = artifacts_dir / f"{target.lower()}_readiness.json"
        if path.exists():
            reports[target] = json.loads(path.read_text(encoding="utf-8"))
        else:
            reports[target] = {
                "target": target,
                "readiness_status": "NOT_READY",
                "missing_evidence": [
                    f"No readiness artifact found for {target}; minimum {MIN_OBSERVED_SAMPLES} verified OBSERVED records required."
                ],
            }
    return reports
