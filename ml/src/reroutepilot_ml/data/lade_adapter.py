"""Public Research Dataset Adapter for Cainiao-AI/LaDe (PUBLIC_RESEARCH provenance only)."""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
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
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

LADE_SOURCE = "Cainiao-AI/LaDe"
LADE_DATASET_VERSION = "LaDe-D (delivery_yt slice)"
LADE_LICENSE = "apache-2.0"
LADE_PROVENANCE = "PUBLIC_RESEARCH"

MISSING_FIELDS_FOR_NDR_RESCUE = [
    "ndr_reason_code",
    "attempt_no",
    "payment_mode",
    "recovery_action",
    "rto_confirmed",
    "customer_response",
]


@dataclass
class LadeIngestionSummary:
    source: str
    dataset_version: str
    license: str
    provenance: str
    ingested_at: str
    total_rows_read: int
    valid_records: int
    rejected_records: int
    duplicate_records: int
    compatible_with_ndr_recovery_target: bool
    missing_fields_for_ndr_rescue: List[str]
    records: List[Dict[str, Any]]


def _parse_lade_timestamp(raw: str) -> Optional[datetime]:
    """Parse LaDe 'MM-DD HH:MM:SS' timestamp using a fixed reference year (2023)."""
    text = (raw or "").strip()
    if not text:
        return None
    for fmt in ("%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            dt = datetime.strptime(text, fmt)
            if fmt.startswith("%m-"):
                dt = dt.replace(year=2023)
            return dt
        except ValueError:
            continue
    return None


def load_lade_delivery_slice(
    csv_path: Path,
    max_rows: Optional[int] = 500,
) -> LadeIngestionSummary:
    """
    Stream-load a bounded slice of Cainiao-AI/LaDe CSV with strict provenance
    and schema validation. Never fabricates NDR/RTO/recovery labels.
    """
    if not csv_path.exists():
        raise FileNotFoundError(f"LaDe slice CSV not found at {csv_path}")

    ingested_at = datetime.now(timezone.utc).isoformat()
    seen_order_ids: set[str] = set()
    records: List[Dict[str, Any]] = []
    total_rows_read = 0
    rejected_records = 0
    duplicate_records = 0

    with csv_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            if max_rows is not None and total_rows_read >= max_rows:
                break
            total_rows_read += 1

            order_id = str(row.get("order_id") or "").strip()
            city = str(row.get("city") or "").strip()
            aoi_type = str(row.get("aoi_type") or "").strip()
            accept_dt = _parse_lade_timestamp(str(row.get("accept_time") or ""))
            delivery_dt = _parse_lade_timestamp(str(row.get("delivery_time") or ""))

            if not order_id or not city or not aoi_type or accept_dt is None or delivery_dt is None:
                rejected_records += 1
                continue

            duration_min = (delivery_dt - accept_dt).total_seconds() / 60.0
            if duration_min < 0:
                rejected_records += 1
                continue

            if order_id in seen_order_ids:
                duplicate_records += 1
                continue
            seen_order_ids.add(order_id)

            records.append(
                {
                    "source": LADE_SOURCE,
                    "dataset_version": LADE_DATASET_VERSION,
                    "license": LADE_LICENSE,
                    "provenance": LADE_PROVENANCE,
                    "ingested_at": ingested_at,
                    "source_record_id": order_id,
                    "city": city,
                    "aoi_type": aoi_type,
                    "accept_hour": accept_dt.hour,
                    "delivery_duration_min": round(duration_min, 2),
                    "within_120_min": int(duration_min <= 120.0),
                    "raw_unmapped": {
                        "region_id": row.get("region_id"),
                        "courier_id": row.get("courier_id"),
                        "aoi_id": row.get("aoi_id"),
                        "ds": row.get("ds"),
                    },
                }
            )

    return LadeIngestionSummary(
        source=LADE_SOURCE,
        dataset_version=LADE_DATASET_VERSION,
        license=LADE_LICENSE,
        provenance=LADE_PROVENANCE,
        ingested_at=ingested_at,
        total_rows_read=total_rows_read,
        valid_records=len(records),
        rejected_records=rejected_records,
        duplicate_records=duplicate_records,
        compatible_with_ndr_recovery_target=False,
        missing_fields_for_ndr_rescue=list(MISSING_FIELDS_FOR_NDR_RESCUE),
        records=records,
    )


def run_lade_public_research_experiment(
    csv_path: Path,
    output_json_path: Optional[Path] = None,
    max_rows: Optional[int] = 500,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Train and evaluate a non-NDR research benchmark on the public LaDe slice:
    P(delivery_duration <= 120 min | accept_hour, city, aoi_type).
    Never mixes with OBSERVED or SIMULATED NDR recovery data.
    """
    summary = load_lade_delivery_slice(csv_path, max_rows=max_rows)
    if len(summary.records) < 20:
        raise ValueError("Insufficient valid LaDe records for public research benchmark.")

    df = pd.DataFrame(summary.records)
    X = df[["accept_hour", "city", "aoi_type"]]
    y = df["within_120_min"].astype(int).to_numpy()

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.25, random_state=seed, stratify=y if len(np.unique(y)) > 1 else None
    )

    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), ["city", "aoi_type"]),
            ("num", "passthrough", ["accept_hour"]),
        ]
    )
    pipe = Pipeline(
        steps=[
            ("prep", preprocessor),
            ("clf", LogisticRegression(max_iter=500, random_state=seed)),
        ]
    )
    pipe.fit(X_train, y_train)
    probs = pipe.predict_proba(X_test)[:, 1]
    preds = (probs >= 0.5).astype(int)

    roc_auc = float(roc_auc_score(y_test, probs)) if len(np.unique(y_test)) > 1 else None
    pr_auc = float(average_precision_score(y_test, probs)) if len(np.unique(y_test)) > 1 else None
    mean_pred = float(np.mean(probs))
    obs_pos = float(np.mean(y_test))

    report = {
        "source": summary.source,
        "dataset_version": summary.dataset_version,
        "license": summary.license,
        "provenance": summary.provenance,
        "total_rows_read": summary.total_rows_read,
        "valid_records": summary.valid_records,
        "rejected_records": summary.rejected_records,
        "duplicate_records": summary.duplicate_records,
        "compatible_with_ndr_recovery_target": False,
        "missing_fields_for_ndr_rescue": summary.missing_fields_for_ndr_rescue,
        "experiment": {
            "experiment_type": "PUBLIC_RESEARCH_ONLY",
            "source": summary.source,
            "dataset_version": summary.dataset_version,
            "license": summary.license,
            "provenance": summary.provenance,
            "operationally_validated": False,
            "compatible_with_ndr_recovery_target": False,
            "target_definition": "P(delivery_duration <= 120 min | accept_hour, city, aoi_type) — non-NDR benchmark",
            "valid_records": summary.valid_records,
            "metrics": {
                "model_name": "lade_2h_sla_logreg",
                "accuracy": round(float(accuracy_score(y_test, preds)), 4),
                "precision": round(float(precision_score(y_test, preds, zero_division=0)), 4),
                "recall": round(float(recall_score(y_test, preds, zero_division=0)), 4),
                "macro_f1": round(float(f1_score(y_test, preds, average="macro", zero_division=0)), 4),
                "roc_auc": round(roc_auc, 4) if roc_auc is not None else None,
                "pr_auc": round(pr_auc, 4) if pr_auc is not None else None,
                "brier_score": round(float(brier_score_loss(y_test, probs)), 4),
                "calibration": {
                    "mean_predicted_prob": round(mean_pred, 4),
                    "observed_positive_rate": round(obs_pos, 4),
                    "calibration_gap": round(abs(mean_pred - obs_pos), 4),
                },
                "confusion_matrix": confusion_matrix(y_test, preds, labels=[0, 1]).tolist(),
                "per_class": classification_report(y_test, preds, output_dict=True, zero_division=0),
            },
            "missing_fields_for_ndr_rescue": summary.missing_fields_for_ndr_rescue,
            "limitations": [
                "LaDe contains completed delivery task durations, not NDR failures, RTO outcomes, or recovery actions.",
                "Incompatible with ReRoutePilot NDR rescue target; never combined with SIMULATED or OBSERVED NDR labels.",
            ],
        },
    }

    if output_json_path is not None:
        output_json_path.parent.mkdir(parents=True, exist_ok=True)
        output_json_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    return report
