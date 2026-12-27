"""Phase 2: Leakage-free NDR Intelligence training and evaluation."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, OrdinalEncoder, StandardScaler

CATEGORICAL_FEATURES = ["brand", "payment_mode", "city", "pincode_prefix2", "primary_item_name"]
NUMERIC_FEATURES = ["attempt_no", "cod_amount", "item_count", "attempted_hour_ist", "attempted_dow_ist"]
ALL_FEATURES = CATEGORICAL_FEATURES + NUMERIC_FEATURES
TARGET_COL = "reason_code"


def load_jsonl_df(path: Path) -> pd.DataFrame:
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return pd.DataFrame(rows)


def evaluate_predictions(y_true: np.ndarray, y_pred: np.ndarray, labels: List[str]) -> Dict[str, Any]:
    report = classification_report(y_true, y_pred, labels=labels, output_dict=True, zero_division=0)
    per_class_f1 = {lbl: round(float(report[lbl]["f1-score"]), 4) for lbl in labels if lbl in report}
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "macro_f1": round(float(f1_score(y_true, y_pred, average="macro", zero_division=0)), 4),
        "weighted_precision": round(
            float(precision_score(y_true, y_pred, average="weighted", zero_division=0)), 4
        ),
        "weighted_recall": round(
            float(recall_score(y_true, y_pred, average="weighted", zero_division=0)), 4
        ),
        "per_class_f1": per_class_f1,
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=labels).tolist(),
    }


def train_and_evaluate_ndr_models(
    train_df: pd.DataFrame,
    val_df: pd.DataFrame,
    test_df: pd.DataFrame,
    artifacts_dir: Path,
    dataset_fingerprint: str,
    seed: int = 42,
) -> Dict[str, Any]:
    labels = sorted(train_df[TARGET_COL].unique().tolist())
    X_train, y_train = train_df[ALL_FEATURES], train_df[TARGET_COL].to_numpy()
    X_val, y_val = val_df[ALL_FEATURES], val_df[TARGET_COL].to_numpy()
    X_test, y_test = test_df[ALL_FEATURES], test_df[TARGET_COL].to_numpy()

    ohe_pre = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), CATEGORICAL_FEATURES),
            ("num", StandardScaler(), NUMERIC_FEATURES),
        ]
    )
    ord_pre = ColumnTransformer(
        transformers=[
            (
                "cat",
                OrdinalEncoder(handle_unknown="use_encoded_value", unknown_value=-1),
                CATEGORICAL_FEATURES,
            ),
            ("num", "passthrough", NUMERIC_FEATURES),
        ]
    )

    candidates: Dict[str, Pipeline] = {
        "logistic_regression": Pipeline(
            [
                ("pre", ohe_pre),
                ("clf", LogisticRegression(max_iter=500, random_state=seed, class_weight="balanced")),
            ]
        ),
        "random_forest": Pipeline(
            [
                ("pre", ohe_pre),
                (
                    "clf",
                    RandomForestClassifier(
                        n_estimators=100,
                        max_depth=12,
                        random_state=seed,
                        n_jobs=1,
                        class_weight="balanced",
                    ),
                ),
            ]
        ),
    }

    catboost_available = False
    try:
        from catboost import CatBoostClassifier  # type: ignore

        catboost_available = True
        candidates["catboost"] = Pipeline(
            [
                ("pre", ord_pre),
                (
                    "clf",
                    CatBoostClassifier(
                        iterations=150,
                        depth=6,
                        learning_rate=0.1,
                        random_seed=seed,
                        thread_count=1,
                        verbose=0,
                    ),
                ),
            ]
        )
    except Exception:
        candidates["hist_gradient_boosting_fallback"] = Pipeline(
            [
                ("pre", ord_pre),
                (
                    "clf",
                    HistGradientBoostingClassifier(
                        max_iter=120,
                        max_depth=6,
                        random_state=seed,
                    ),
                ),
            ]
        )

    results: Dict[str, Any] = {}
    best_name = ""
    best_val_f1 = -1.0
    best_pipeline: Pipeline | None = None

    for name, pipe in candidates.items():
        t0 = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = round(time.perf_counter() - t0, 4)

        val_pred = pipe.predict(X_val)
        val_metrics = evaluate_predictions(y_val, val_pred, labels)

        t1 = time.perf_counter()
        test_pred = pipe.predict(X_test)
        infer_ms_per_sample = round(((time.perf_counter() - t1) * 1000.0) / max(1, len(X_test)), 4)
        test_metrics = evaluate_predictions(y_test, test_pred, labels)

        results[name] = {
            "train_seconds": train_sec,
            "infer_ms_per_sample": infer_ms_per_sample,
            "val": val_metrics,
            "test": test_metrics,
        }

        if val_metrics["macro_f1"] > best_val_f1:
            best_val_f1 = val_metrics["macro_f1"]
            best_name = name
            best_pipeline = pipe

    assert best_pipeline is not None
    perm = permutation_importance(
        best_pipeline, X_val, y_val, n_repeats=5, random_state=seed, scoring="f1_macro"
    )
    feature_importance = {
        feat: round(float(imp), 4)
        for feat, imp in sorted(
            zip(ALL_FEATURES, perm.importances_mean), key=lambda x: x[1], reverse=True
        )
    }

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    model_version = f"ndr-{best_name}-v1.0.0"

    model_path = artifacts_dir / "model.joblib"
    joblib.dump(best_pipeline, model_path)
    model_size_kb = round(model_path.stat().st_size / 1024.0, 2)

    (artifacts_dir / "feature_schema.json").write_text(
        json.dumps(
            {
                "categorical_features": CATEGORICAL_FEATURES,
                "numeric_features": NUMERIC_FEATURES,
                "excluded_leakage_features": ["courier_remark", "ndr_id", "awb", "attempted_at"],
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    (artifacts_dir / "label_mapping.json").write_text(
        json.dumps({i: lbl for i, lbl in enumerate(labels)}, indent=2), encoding="utf-8"
    )
    (artifacts_dir / "training_config.json").write_text(
        json.dumps(
            {
                "model_version": model_version,
                "selected_model": best_name,
                "catboost_installed": catboost_available,
                "random_seed": seed,
                "dataset_fingerprint": dataset_fingerprint,
                "train_rows": len(train_df),
                "val_rows": len(val_df),
                "test_rows": len(test_df),
                "trained_at": datetime.now(timezone.utc).isoformat(),
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    summary = {
        "model_version": model_version,
        "selected_model": best_name,
        "model_size_kb": model_size_kb,
        "labels": labels,
        "catboost_installed": catboost_available,
        "permutation_importance_val_macro_f1": feature_importance,
        "models": results,
    }
    (artifacts_dir / "metrics.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary
