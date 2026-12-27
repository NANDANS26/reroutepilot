"""Phase 3: Customer Understanding multilingual intent training & evaluation."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import joblib
import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression, SGDClassifier
from sklearn.metrics import accuracy_score, brier_score_loss, confusion_matrix, f1_score
from sklearn.pipeline import FeatureUnion, Pipeline

from reroutepilot_ml.models.ndr_trainer import load_jsonl_df


def compute_calibration_metrics(
    y_true: np.ndarray, probs: np.ndarray, classes: List[str], n_bins: int = 5
) -> Dict[str, Any]:
    """Compute multiclass Brier score, ECE, and reliability diagram bins."""
    class_to_idx = {c: i for i, c in enumerate(classes)}
    y_idx = np.array([class_to_idx[str(lbl)] for lbl in y_true])
    one_hot = np.zeros_like(probs)
    one_hot[np.arange(len(y_idx)), y_idx] = 1.0
    multiclass_brier = round(float(np.mean(np.sum((probs - one_hot) ** 2, axis=1))), 4)

    confidences = probs.max(axis=1)
    preds = np.array([classes[int(i)] for i in probs.argmax(axis=1)])
    accuracies = (preds == y_true).astype(float)

    bins = np.linspace(0.0, 1.0, n_bins + 1)
    reliability_bins: List[Dict[str, Any]] = []
    ece = 0.0
    for b_idx in range(n_bins):
        lo, hi = bins[b_idx], bins[b_idx + 1]
        if b_idx == n_bins - 1:
            mask = (confidences >= lo) & (confidences <= hi)
        else:
            mask = (confidences >= lo) & (confidences < hi)
        count = int(mask.sum())
        if count > 0:
            avg_conf = float(confidences[mask].mean())
            avg_acc = float(accuracies[mask].mean())
            ece += (count / len(y_true)) * abs(avg_acc - avg_conf)
            reliability_bins.append(
                {
                    "bin": f"{lo:.1f}-{hi:.1f}",
                    "count": count,
                    "avg_confidence": round(avg_conf, 4),
                    "accuracy": round(avg_acc, 4),
                }
            )
    return {
        "sample_count": int(len(y_true)),
        "multiclass_brier_score": multiclass_brier,
        "ece": round(float(ece), 4),
        "reliability_bins": reliability_bins,
    }


def evaluate_multilingual(df: pd.DataFrame, y_pred: np.ndarray, labels: List[str]) -> Dict[str, Any]:
    y_true = df["intent"].to_numpy()
    overall = {
        "total_messages": len(df),
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "macro_f1": round(float(f1_score(y_true, y_pred, average="macro", zero_division=0)), 4),
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=labels).tolist(),
    }
    per_lang: Dict[str, Any] = {}
    for lang in sorted(df["language"].unique().tolist()):
        mask = (df["language"] == lang).to_numpy()
        per_lang[lang] = {
            "messages": int(mask.sum()),
            "accuracy": round(float(accuracy_score(y_true[mask], y_pred[mask])), 4),
            "macro_f1": round(
                float(f1_score(y_true[mask], y_pred[mask], average="macro", zero_division=0)), 4
            ),
        }
    return {"overall": overall, "per_language": per_lang}


def train_and_evaluate_intent_models(
    train_df: pd.DataFrame,
    val_df: pd.DataFrame,
    gold_df: pd.DataFrame,
    artifacts_dir: Path,
    gold_fingerprint: str,
    seed: int = 42,
) -> Dict[str, Any]:
    labels = sorted(train_df["intent"].unique().tolist())
    X_train, y_train = train_df["text_norm"].tolist(), train_df["intent"].to_numpy()
    X_val = val_df["text_norm"].tolist()
    X_gold = gold_df["text_norm"].tolist()

    # Model 1: Character-WB TF-IDF + Logistic Regression (multilingual EN/HI/HINGLISH/TA)
    tfidf_lr = Pipeline(
        [
            (
                "vec",
                TfidfVectorizer(
                    analyzer="char_wb",
                    ngram_range=(2, 5),
                    sublinear_tf=True,
                    min_df=1,
                    max_features=25000,
                ),
            ),
            ("clf", LogisticRegression(max_iter=1000, C=3.0, random_state=seed, class_weight="balanced")),
        ]
    )

    # Model 2: Subword-ngram SGD log-loss (fastText-equivalent when native fasttext wheel is unavailable)
    subword_sgd = Pipeline(
        [
            (
                "vec",
                TfidfVectorizer(
                    analyzer="char_wb",
                    ngram_range=(3, 6),
                    sublinear_tf=True,
                    min_df=1,
                    max_features=25000,
                ),
            ),
            (
                "clf",
                SGDClassifier(
                    loss="log_loss",
                    alpha=1e-4,
                    max_iter=1000,
                    random_state=seed,
                    class_weight="balanced",
                ),
            ),
        ]
    )

    # Model 3: Combined Word + Character TF-IDF + Logistic Regression
    word_char_lr = Pipeline(
        [
            (
                "vec",
                FeatureUnion(
                    [
                        (
                            "char",
                            TfidfVectorizer(
                                analyzer="char_wb",
                                ngram_range=(2, 5),
                                sublinear_tf=True,
                                min_df=1,
                                max_features=20000,
                            ),
                        ),
                        (
                            "word",
                            TfidfVectorizer(
                                analyzer="word",
                                ngram_range=(1, 2),
                                sublinear_tf=True,
                                min_df=1,
                                max_features=10000,
                            ),
                        ),
                    ]
                ),
            ),
            ("clf", LogisticRegression(max_iter=1000, C=2.0, random_state=seed, class_weight="balanced")),
        ]
    )

    candidates: Dict[str, Pipeline] = {
        "tfidf_char_logreg": tfidf_lr,
        "subword_ngram_sgd": subword_sgd,
        "tfidf_word_char_logreg": word_char_lr,
    }

    fasttext_installed = False
    try:
        import fasttext  # type: ignore  # noqa: F401

        fasttext_installed = True
    except Exception:
        fasttext_installed = False

    results: Dict[str, Any] = {}
    best_name = ""
    best_val_f1 = -1.0
    best_pipe: Pipeline | None = None

    for name, pipe in candidates.items():
        t0 = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = round(time.perf_counter() - t0, 4)

        val_pred = pipe.predict(X_val)
        val_eval = evaluate_multilingual(val_df, val_pred, labels)

        t1 = time.perf_counter()
        gold_pred = pipe.predict(X_gold)
        infer_ms = round(((time.perf_counter() - t1) * 1000.0) / max(1, len(X_gold)), 4)
        gold_eval = evaluate_multilingual(gold_df, gold_pred, labels)

        results[name] = {
            "train_seconds": train_sec,
            "infer_ms_per_message": infer_ms,
            "val_synthetic": val_eval,
            "gold_protected_eval": gold_eval,
        }

        if val_eval["overall"]["macro_f1"] > best_val_f1:
            best_val_f1 = val_eval["overall"]["macro_f1"]
            best_name = name
            best_pipe = pipe

    assert best_pipe is not None
    # Evaluate probability calibration on the non-gold validation set
    raw_val_probs = best_pipe.predict_proba(X_val)
    raw_cal = compute_calibration_metrics(val_df["intent"].to_numpy(), raw_val_probs, labels)
    calibration_report: Dict[str, Any] = {
        "raw": raw_cal,
        "selected_calibration": "raw_uncalibrated",
        "is_calibrated_probability": False,
        "reason": "Validation split is small; raw scores retained without claiming probability calibration.",
    }
    try:
        sigmoid_cal = CalibratedClassifierCV(best_pipe, method="sigmoid", cv=3)
        sigmoid_cal.fit(X_train, y_train)
        sig_probs = sigmoid_cal.predict_proba(X_val)
        calibration_report["sigmoid_cv3"] = compute_calibration_metrics(
            val_df["intent"].to_numpy(), sig_probs, labels
        )
        isotonic_cal = CalibratedClassifierCV(best_pipe, method="isotonic", cv=3)
        isotonic_cal.fit(X_train, y_train)
        iso_probs = isotonic_cal.predict_proba(X_val)
        calibration_report["isotonic_cv3"] = compute_calibration_metrics(
            val_df["intent"].to_numpy(), iso_probs, labels
        )
    except Exception as exc:
        calibration_report["calibration_eval_note"] = str(exc)

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    model_version = f"intent-{best_name}-v1.0.0"

    model_path = artifacts_dir / "model.joblib"
    joblib.dump(best_pipe, model_path)
    model_size_kb = round(model_path.stat().st_size / 1024.0, 2)

    (artifacts_dir / "label_mapping.json").write_text(
        json.dumps({i: lbl for i, lbl in enumerate(labels)}, indent=2), encoding="utf-8"
    )
    (artifacts_dir / "training_config.json").write_text(
        json.dumps(
            {
                "model_version": model_version,
                "selected_model": best_name,
                "fasttext_installed": fasttext_installed,
                "random_seed": seed,
                "uncertainty_threshold": 0.45,
                "train_rows_synthetic": len(train_df),
                "val_rows_synthetic": len(val_df),
                "gold_eval_rows_held_out": len(gold_df),
                "gold_fingerprint": gold_fingerprint,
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
        "fasttext_installed": fasttext_installed,
        "labels": labels,
        "calibration": calibration_report,
        "models": results,
    }
    (artifacts_dir / "metrics.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary
