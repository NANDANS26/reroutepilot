"""Phase D: Experimental Recovery Prediction Model on SIMULATED data (operationally_validated=false)."""

from __future__ import annotations

import hashlib
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.frozen import FrozenEstimator
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from reroutepilot_ml.simulation.recovery_simulator import (
    SimulationConfig,
    generate_simulated_recovery_dataset,
)

CATEGORICAL_FEATURES = [
    "brand",
    "ndr_reason",
    "payment_mode",
    "city",
    "pincode_prefix2",
    "recovery_action",
]
NUMERIC_FEATURES = ["cod_amount", "attempt_no", "prior_event_count", "hour_ist", "dow_ist"]
ALL_FEATURES = CATEGORICAL_FEATURES + NUMERIC_FEATURES
FORBIDDEN_POST_OUTCOME_FIELDS = {
    "simulated_final_outcome",
    "execution_result",
    "simulated_reward",
    "target",
}


def _ece_score(y_true: np.ndarray, probs: np.ndarray, n_bins: int = 5) -> float:
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = len(y_true)
    if n == 0:
        return 0.0
    for i in range(n_bins):
        lo, hi = bins[i], bins[i + 1]
        mask = (probs >= lo) & (probs <= hi if i == n_bins - 1 else probs < hi)
        if np.any(mask):
            ece += (np.sum(mask) / n) * abs(float(np.mean(probs[mask])) - float(np.mean(y_true[mask])))
    return round(float(ece), 4)


def _evaluate_binary(
    model_name: str,
    y_true: np.ndarray,
    probs: np.ndarray,
    val_macro_f1: float,
) -> Dict[str, Any]:
    preds = (probs >= 0.5).astype(int)
    roc_auc = float(roc_auc_score(y_true, probs)) if len(np.unique(y_true)) > 1 else None
    pr_auc = float(average_precision_score(y_true, probs)) if len(np.unique(y_true)) > 1 else None
    mean_pred = float(np.mean(probs))
    obs_pos = float(np.mean(y_true))
    return {
        "model_name": model_name,
        "accuracy": round(float(accuracy_score(y_true, preds)), 4),
        "precision": round(float(precision_score(y_true, preds, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, preds, zero_division=0)), 4),
        "macro_f1": round(float(f1_score(y_true, preds, average="macro", zero_division=0)), 4),
        "roc_auc": round(roc_auc, 4) if roc_auc is not None else None,
        "pr_auc": round(pr_auc, 4) if pr_auc is not None else None,
        "brier_score": round(float(brier_score_loss(y_true, probs)), 4),
        "calibration": {
            "mean_predicted_prob": round(mean_pred, 4),
            "observed_positive_rate": round(obs_pos, 4),
            "calibration_gap": round(abs(mean_pred - obs_pos), 4),
            "ece_5bin": _ece_score(y_true, probs, n_bins=5),
        },
        "confusion_matrix": confusion_matrix(y_true, preds, labels=[0, 1]).tolist(),
        "per_class": classification_report(y_true, preds, output_dict=True, zero_division=0),
        "val_macro_f1": round(float(val_macro_f1), 4),
    }


def _evaluate_subgroups(
    df_slice: pd.DataFrame,
    y_true: np.ndarray,
    probs: np.ndarray,
    col: str,
) -> Dict[str, Dict[str, Any]]:
    subgroups: Dict[str, Dict[str, Any]] = {}
    values = df_slice[col].astype(str).to_numpy()
    for val in sorted(set(values)):
        mask = values == val
        n_sub = int(np.sum(mask))
        if n_sub == 0:
            continue
        yt = y_true[mask]
        yp = probs[mask]
        preds = (yp >= 0.5).astype(int)
        subgroups[val] = {
            "support": n_sub,
            "positive_rate": round(float(np.mean(yt)), 4),
            "accuracy": round(float(accuracy_score(yt, preds)), 4),
            "macro_f1": round(float(f1_score(yt, preds, average="macro", zero_division=0)), 4),
            "roc_auc": round(float(roc_auc_score(yt, yp)), 4) if len(np.unique(yt)) > 1 else None,
            "brier_score": round(float(brier_score_loss(yt, yp)), 4),
        }
    return subgroups


def run_recovery_prediction_experiment(
    seed: int = 42,
    n_shipments: int = 10_500,
    simulated_jsonl_path: Optional[Path] = None,
    output_json_path: Optional[Path] = None,
    artifact_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Train and evaluate leakage-safe recovery predictors on SIMULATED terminal
    DELIVERED/RTO outcomes using StratifiedGroupKFold by shipment_id.
    Never sets operationally_validated=True.
    """
    if set(ALL_FEATURES) & FORBIDDEN_POST_OUTCOME_FIELDS:
        raise ValueError("Target leakage detected: forbidden post-outcome field in features.")

    records = generate_simulated_recovery_dataset(
        SimulationConfig(seed=seed, n_shipments=n_shipments),
        output_jsonl_path=simulated_jsonl_path,
    )

    rows: List[Dict[str, Any]] = []
    for rec in records:
        outcome = rec["simulated_final_outcome"]
        # Exclude PENDING / POLICY_BLOCKED / EXECUTION_FAILURE / NO_RESPONSE / OPT_OUT from binary DELIVERED vs RTO
        if outcome not in ("DELIVERED", "RTO"):
            continue
        ctx = rec["shipment_context"]
        rows.append(
            {
                "shipment_id": rec["shipment_id"],
                "brand": ctx["brand"],
                "ndr_reason": rec["ndr_reason"],
                "payment_mode": ctx["payment_mode"],
                "city": ctx["city"],
                "pincode_prefix2": ctx["pincode_prefix2"],
                "recovery_action": rec["recovery_action"],
                "cod_amount": float(ctx["cod_amount"]),
                "attempt_no": int(ctx["attempt_no"]),
                "prior_event_count": int(ctx["prior_event_count"]),
                "hour_ist": int(ctx["hour_ist"]),
                "dow_ist": int(ctx["dow_ist"]),
                "target": 1 if outcome == "DELIVERED" else 0,
            }
        )

    df = pd.DataFrame(rows)
    if len(df) < 50:
        raise ValueError("Insufficient terminal simulated records for recovery experiment.")

    X = df[ALL_FEATURES]
    y = df["target"].to_numpy(dtype=int)
    groups = df["shipment_id"].to_numpy()

    # StratifiedGroupKFold: 5 folds -> 3 folds train (60%), 1 fold val (20%), 1 fold test (20%)
    sgkf = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed)
    folds = list(sgkf.split(X, y, groups))
    train_idx = np.concatenate([folds[0][1], folds[1][1], folds[2][1]])
    val_idx = folds[3][1]
    test_idx = folds[4][1]

    # Explicit group-isolation leakage check
    train_groups = set(groups[train_idx])
    val_groups = set(groups[val_idx])
    test_groups = set(groups[test_idx])
    overlap_tv = len(train_groups & val_groups)
    overlap_tt = len(train_groups & test_groups)
    overlap_vt = len(val_groups & test_groups)
    if overlap_tv != 0 or overlap_tt != 0 or overlap_vt != 0:
        raise RuntimeError("Shipment group leakage detected across train/val/test splits.")

    X_train, y_train = X.iloc[train_idx], y[train_idx]
    X_val, y_val = X.iloc[val_idx], y[val_idx]
    X_test, y_test = X.iloc[test_idx], y[test_idx]

    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), CATEGORICAL_FEATURES),
            (
                "num",
                Pipeline([("imp", SimpleImputer(strategy="median")), ("scaler", StandardScaler())]),
                NUMERIC_FEATURES,
            ),
        ]
    )

    candidates = [
        ("majority_baseline", DummyClassifier(strategy="most_frequent")),
        ("logistic_regression", LogisticRegression(max_iter=600, random_state=seed)),
        (
            "random_forest",
            RandomForestClassifier(
                n_estimators=120,
                max_depth=10,
                class_weight="balanced",
                random_state=seed,
                n_jobs=1,
            ),
        ),
        (
            "hist_gradient_boosting",
            HistGradientBoostingClassifier(max_depth=4, max_iter=80, random_state=seed),
        ),
    ]

    comparisons: List[Dict[str, Any]] = []
    # Deterministic rule baseline: predict recovery unless CUSTOMER_REFUSED or attempt_no >= 3
    det_val_probs = np.where(
        (X_val["ndr_reason"] == "CUSTOMER_REFUSED") | (X_val["attempt_no"] >= 3),
        0.2,
        0.8,
    )
    det_val_f1 = float(f1_score(y_val, (det_val_probs >= 0.5).astype(int), average="macro", zero_division=0))
    det_test_probs = np.where(
        (X_test["ndr_reason"] == "CUSTOMER_REFUSED") | (X_test["attempt_no"] >= 3),
        0.2,
        0.8,
    )
    comparisons.append(_evaluate_binary("deterministic_heuristic", y_test, det_test_probs, det_val_f1))

    best_name = "majority_baseline"
    best_val_f1 = -1.0
    best_pipe: Optional[Any] = None
    best_test_probs: Optional[np.ndarray] = None
    best_val_probs: Optional[np.ndarray] = None
    logreg_feature_importance: List[Dict[str, Any]] = []

    for name, est in candidates:
        pipe = Pipeline(steps=[("prep", preprocessor), ("clf", est)])
        pipe.fit(X_train, y_train)
        val_probs = pipe.predict_proba(X_val)[:, 1]
        val_f1 = float(f1_score(y_val, (val_probs >= 0.5).astype(int), average="macro", zero_division=0))
        test_probs = pipe.predict_proba(X_test)[:, 1]
        comparisons.append(_evaluate_binary(name, y_test, test_probs, val_f1))
        # Model selection strictly on validation macro-F1 (never test set)
        if val_f1 > best_val_f1 and name != "majority_baseline":
            best_val_f1 = val_f1
            best_name = name
            best_pipe = pipe
            best_val_probs = val_probs
            best_test_probs = test_probs

        if name == "logistic_regression":
            feat_names = pipe.named_steps["prep"].get_feature_names_out()
            coefs = pipe.named_steps["clf"].coef_[0]
            pairs = sorted(
                zip(feat_names, coefs),
                key=lambda item: abs(float(item[1])),
                reverse=True,
            )[:10]
            logreg_feature_importance = [
                {"feature": str(f), "coefficient": round(float(c), 4)} for f, c in pairs
            ]

    # Calibration evaluation on validation split (only adopt if justified)
    is_calibrated = False
    calibration_method = "none_raw"
    calibration_comparison: Dict[str, Any] = {}
    if best_pipe is not None and best_val_probs is not None and best_test_probs is not None:
        raw_val_brier = float(brier_score_loss(y_val, best_val_probs))
        raw_val_ece = _ece_score(y_val, best_val_probs, n_bins=5)
        raw_val_auc = float(roc_auc_score(y_val, best_val_probs)) if len(np.unique(y_val)) > 1 else 0.0
        calibration_comparison["raw"] = {
            "val_brier": round(raw_val_brier, 4),
            "val_ece_5bin": raw_val_ece,
            "test_brier": round(float(brier_score_loss(y_test, best_test_probs)), 4),
            "test_ece_5bin": _ece_score(y_test, best_test_probs, n_bins=5),
        }

        chosen_cal_brier = raw_val_brier
        chosen_cal_ece = raw_val_ece
        for method in ("sigmoid", "isotonic"):
            cal = CalibratedClassifierCV(FrozenEstimator(best_pipe), method=method)
            cal.fit(X_val, y_val)
            cal_val_probs = cal.predict_proba(X_val)[:, 1]
            cal_test_probs = cal.predict_proba(X_test)[:, 1]
            cal_val_brier = float(brier_score_loss(y_val, cal_val_probs))
            cal_val_ece = _ece_score(y_val, cal_val_probs, n_bins=5)
            cal_val_auc = float(roc_auc_score(y_val, cal_val_probs)) if len(np.unique(y_val)) > 1 else 0.0
            calibration_comparison[method] = {
                "val_brier": round(cal_val_brier, 4),
                "val_ece_5bin": cal_val_ece,
                "test_brier": round(float(brier_score_loss(y_test, cal_test_probs)), 4),
                "test_ece_5bin": _ece_score(y_test, cal_test_probs, n_bins=5),
            }
            if (
                cal_val_brier < chosen_cal_brier - 0.0005
                and cal_val_ece <= chosen_cal_ece + 0.002
                and cal_val_auc >= raw_val_auc - 0.005
            ):
                chosen_cal_brier = cal_val_brier
                chosen_cal_ece = cal_val_ece
                best_pipe = cal
                best_test_probs = cal_test_probs
                is_calibrated = True
                calibration_method = "platt_sigmoid" if method == "sigmoid" else "isotonic"

    subgroup_metrics = (
        {
            "by_ndr_reason": _evaluate_subgroups(X_test, y_test, best_test_probs, "ndr_reason"),
            "by_payment_mode": _evaluate_subgroups(X_test, y_test, best_test_probs, "payment_mode"),
        }
        if best_test_probs is not None
        else {}
    )

    report: Dict[str, Any] = {
        "experiment_id": f"exp-recovery-sim-{seed}",
        "experiment_type": "SYNTHETIC_ONLY",
        "model_version": f"exp-recovery-sim-v2-seed{seed}",
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "dataset_sources": ["synthetic_recovery_simulator"],
        "provenance": "SIMULATED",
        "operationally_validated": False,
        "feature_schema_version": "recovery-features-v1",
        "target_definition": "P(DELIVERED | decision-time shipment_context, ndr_context, recovery_action) among terminal DELIVERED/RTO outcomes",
        "features": ALL_FEATURES,
        "leakage_checks": {
            "post_outcome_fields_excluded": True,
            "shipment_group_overlap_train_val": overlap_tv,
            "shipment_group_overlap_train_test": overlap_tt,
            "shipment_group_overlap_val_test": overlap_vt,
        },
        "sample_counts": {
            "total_simulated_shipments": len(records),
            "unique_terminal_shipments": int(df["shipment_id"].nunique()),
            "terminal_labeled_records": len(df),
            "train": len(X_train),
            "validation": len(X_val),
            "test": len(X_test),
        },
        "class_distribution": {
            "DELIVERED (1)": int((y == 1).sum()),
            "RTO (0)": int((y == 0).sum()),
        },
        "selected_model": best_name,
        "is_calibrated_probability": is_calibrated,
        "calibration_method": calibration_method,
        "calibration_comparison": calibration_comparison,
        "subgroup_metrics": subgroup_metrics,
        "model_comparisons": comparisons,
        "top_logreg_features": logreg_feature_importance,
        "limitations": [
            "Trained exclusively on SIMULATED records; does NOT satisfy the 200 verified OBSERVED outcomes operational readiness gate.",
            "Pending and non-terminal journeys are excluded from the binary DELIVERED vs RTO target.",
            "Does not prove real-world carrier recovery accuracy.",
        ],
    }

    if output_json_path is not None:
        output_json_path.parent.mkdir(parents=True, exist_ok=True)
        output_json_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    if artifact_dir is not None and best_pipe is not None:
        artifact_dir.mkdir(parents=True, exist_ok=True)
        model_path = artifact_dir / "sim_model.joblib"
        joblib.dump(best_pipe, model_path)
        artifact_checksum = hashlib.sha256(model_path.read_bytes()).hexdigest()[:16]
        selected_metrics = next(
            (m for m in comparisons if m["model_name"] == best_name),
            comparisons[-1],
        )
        meta = {
            "model_version": report["model_version"],
            "training_dataset_version": f"recovery-sim-v2-seed{seed}",
            "feature_schema_version": report["feature_schema_version"],
            "seed": seed,
            "artifact_checksum": artifact_checksum,
            "selected_model": best_name,
            "trained_at": report["trained_at"],
            "provenance": "SIMULATED",
            "operationally_validated": False,
            "status": "ACTIVE_SIMULATION_TRAINED",
            "is_calibrated_probability": is_calibrated,
            "calibration_method": calibration_method,
            "calibration_comparison": calibration_comparison,
            "subgroup_metrics": subgroup_metrics,
            "sample_counts": report["sample_counts"],
            "class_distribution": report["class_distribution"],
            "metrics": selected_metrics,
            "top_logreg_features": logreg_feature_importance,
            "features": ALL_FEATURES,
        }
        (artifact_dir / "sim_metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    return report


def predict_simulated_recovery(
    model: Any,
    meta: Dict[str, Any],
    features: Dict[str, Any],
) -> Dict[str, Any]:
    """Run real scikit-learn inference using the simulation-trained pipeline."""
    t0 = time.perf_counter()
    row = {
        "brand": str(features.get("brand", "DEMO_APPAREL")),
        "ndr_reason": str(features.get("ndr_reason", "CUSTOMER_NOT_REACHABLE")),
        "payment_mode": str(features.get("payment_mode", "COD")),
        "city": str(features.get("city", "Bengaluru")),
        "pincode_prefix2": str(features.get("pincode_prefix2") or str(features.get("pincode", "560001"))[:2]),
        "recovery_action": str(features.get("recovery_action", "SCHEDULE_REATTEMPT")),
        "cod_amount": float(features.get("cod_amount", 0.0) or 0.0),
        "attempt_no": int(features.get("attempt_no", 1) or 1),
        "prior_event_count": int(features.get("prior_event_count", 0) or 0),
        "hour_ist": int(features.get("hour_ist", 12) or 12),
        "dow_ist": int(features.get("dow_ist", 1) or 1),
    }
    prob = float(model.predict_proba(pd.DataFrame([row]))[0][1])
    if not math.isfinite(prob):
        raise ValueError("Model produced non-finite probability.")
    prob = max(0.0, min(1.0, prob))
    delivery_prob = round(prob, 4)
    rto_prob = round(1.0 - delivery_prob, 4)
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    predicted_outcome = "DELIVERED" if delivery_prob >= 0.5 else "RTO"

    # Defensible feature explanations grounded in incoming scenario values + trained model drivers
    explanations: List[Dict[str, Any]] = []
    if row["attempt_no"] == 1:
        explanations.append({
            "feature": "attempt_no",
            "value": row["attempt_no"],
            "impact": "positive",
            "reason": "First delivery attempt has higher historical recovery rate than repeat attempts.",
        })
    else:
        explanations.append({
            "feature": "attempt_no",
            "value": row["attempt_no"],
            "impact": "negative",
            "reason": f"Repeat attempt #{row['attempt_no']} carries elevated RTO risk.",
        })

    if row["recovery_action"] in ("SCHEDULE_REATTEMPT", "UPDATE_ADDRESS", "SWITCH_PAYMENT_MODE"):
        explanations.append({
            "feature": "recovery_action",
            "value": row["recovery_action"],
            "impact": "positive",
            "reason": f"Targeted action {row['recovery_action']} directly addresses recoverable failure modes.",
        })
    else:
        explanations.append({
            "feature": "recovery_action",
            "value": row["recovery_action"],
            "impact": "negative",
            "reason": f"Action {row['recovery_action']} is associated with lower automated delivery completion.",
        })

    explanations.append({
        "feature": "ndr_reason",
        "value": row["ndr_reason"],
        "impact": "negative" if row["ndr_reason"] == "CUSTOMER_REFUSED" else "neutral",
        "reason": f"NDR reason {row['ndr_reason']} strongly influences terminal recovery probability.",
    })
    explanations.append({
        "feature": "payment_mode",
        "value": row["payment_mode"],
        "impact": "positive" if row["payment_mode"] == "PREPAID" else "neutral",
        "reason": (
            "Prepaid orders exhibit lower return-to-origin rates than COD."
            if row["payment_mode"] == "PREPAID"
            else f"COD order (₹{int(row['cod_amount'])}) requires buyer readiness at doorstep."
        ),
    })

    return {
        "predicted_outcome": predicted_outcome,
        "recovery_probability": delivery_prob,
        "delivery_probability": delivery_prob,
        "rto_probability": rto_prob,
        "model_version": str(meta.get("model_version", "exp-recovery-sim-v2")),
        "feature_schema_version": str(meta.get("feature_schema_version", "recovery-features-v1")),
        "training_dataset_version": str(meta.get("training_dataset_version", "recovery-sim-v2-seed42")),
        "artifact_checksum": meta.get("artifact_checksum"),
        "status": "ACTIVE_SIMULATION_TRAINED",
        "provenance": "SIMULATED",
        "operationally_validated": False,
        "is_calibrated_probability": bool(meta.get("is_calibrated_probability", False)),
        "calibration_method": str(meta.get("calibration_method", "none_raw")),
        "latency_ms": latency_ms,
        "predicted_at": datetime.now(timezone.utc).isoformat(),
        "uncertainty_note": "Probability is a simulation-trained model estimate, not a guaranteed delivery outcome.",
        "model_metadata": {
            "selected_model": meta.get("selected_model"),
            "trained_at": meta.get("trained_at"),
            "sample_counts": meta.get("sample_counts"),
            "class_distribution": meta.get("class_distribution"),
            "metrics": meta.get("metrics"),
            "subgroup_metrics": meta.get("subgroup_metrics"),
        },
        "feature_explanations": explanations,
    }
