from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from reroutepilot_ml.data.outcome_pipeline import (
    OutcomeIngestionStore,
    build_leakage_safe_target_frame,
)
from reroutepilot_ml.inference.app import create_app
from reroutepilot_ml.models.linucb import LinUCBBandit
from reroutepilot_ml.models.offline_eval import OfflineDecisionRecord, evaluate_linucb_offline
from reroutepilot_ml.models.recovery_trainer import check_recovery_readiness, train_recovery_target
from reroutepilot_ml.scheduling.feasibility import evaluate_schedule_candidates
from reroutepilot_ml.schemas.decision import DecisionContextV1
from reroutepilot_ml.schemas.recovery import RecoveryOutcomeEventInput
from reroutepilot_ml.schemas.scheduling import KnownSlotCapacityInput, ScheduleRecommendRequest


def test_outcome_ingestion_dedup_conflict_and_tms_verification() -> None:
    store = OutcomeIngestionStore()
    now = datetime(2026, 12, 24, 10, 0, tzinfo=timezone.utc)

    # Unverified DELIVERED from non-TMS source is rejected
    rejected = store.ingest(
        RecoveryOutcomeEventInput(
            idempotency_key="k_unverified",
            shipment_id="ship_1",
            brand_id="brand_1",
            outcome_type="DELIVERED",
            verification_status="UNVERIFIED",
            provenance="INFERRED",
            source_system="AI_AGENT",
            occurred_at=now,
        )
    )
    assert rejected.status == "REJECTED"
    assert len(store.errors) == 1

    # REATTEMPT_SCHEDULED does not mark delivered_confirmed
    sched = store.ingest(
        RecoveryOutcomeEventInput(
            idempotency_key="k_sched",
            shipment_id="ship_1",
            brand_id="brand_1",
            outcome_type="REATTEMPT_SCHEDULED",
            verification_status="VERIFIED",
            provenance="OBSERVED",
            source_system="TMS_SANDBOX",
            occurred_at=now,
        )
    )
    assert sched.status == "ACCEPTED"
    assert store.get_state("ship_1").delivered_confirmed is False  # type: ignore[union-attr]
    assert store.get_state("ship_1").current_outcome == "REATTEMPT_SCHEDULED"  # type: ignore[union-attr]

    # Duplicate idempotency_key is idempotent
    dup = store.ingest(
        RecoveryOutcomeEventInput(
            idempotency_key="k_sched",
            shipment_id="ship_1",
            brand_id="brand_1",
            outcome_type="REATTEMPT_SCHEDULED",
            verification_status="VERIFIED",
            provenance="OBSERVED",
            source_system="TMS_SANDBOX",
            occurred_at=now,
        )
    )
    assert dup.status == "DUPLICATE"

    # Verified TMS DELIVERED succeeds, followed by conflicting RTO
    delivered = store.ingest(
        RecoveryOutcomeEventInput(
            idempotency_key="k_deliv",
            shipment_id="ship_1",
            brand_id="brand_1",
            outcome_type="DELIVERED",
            verification_status="VERIFIED",
            provenance="OBSERVED",
            source_system="TMS_WEBHOOK",
            occurred_at=now + timedelta(hours=2),
        )
    )
    assert delivered.status == "ACCEPTED"
    assert store.get_state("ship_1").delivered_confirmed is True  # type: ignore[union-attr]

    conflict = store.ingest(
        RecoveryOutcomeEventInput(
            idempotency_key="k_rto_conflict",
            shipment_id="ship_1",
            brand_id="brand_1",
            outcome_type="RTO",
            verification_status="VERIFIED",
            provenance="OBSERVED",
            source_system="TMS_WEBHOOK",
            occurred_at=now + timedelta(hours=3),
        )
    )
    assert conflict.status == "CONFLICT"
    assert store.get_state("ship_1").has_conflict is True  # type: ignore[union-attr]
    assert store.get_state("ship_1").verification_status == "CONFLICTING"  # type: ignore[union-attr]


def test_future_leakage_prevention_and_recovery_readiness(tmp_path: Path) -> None:
    pred_ts = datetime(2026, 12, 24, 10, 0, tzinfo=timezone.utc)
    records = [
        {
            "shipment_id": "s1",
            "brand": "B1",
            "reason_code": "ADDRESS_ISSUE",
            "payment_mode": "COD",
            "cod_amount": 500,
            "attempt_no": 1,
            "city": "Mumbai",
            "pincode": "400001",
            "action_attempted": "REQUEST_ADDRESS_CONFIRMATION",
            "prediction_timestamp": pred_ts.isoformat(),
            "outcome_status": "REATTEMPT_SCHEDULED",
            "verified_delivered": False,
            "label_delivered_after_action": 1,  # Should be zeroed when only REATTEMPT_SCHEDULED
            "provenance": "OBSERVED",
            "verification_status": "VERIFIED",
            "events": [
                {"occurred_at": (pred_ts - timedelta(minutes=10)).isoformat()},
                {"occurred_at": (pred_ts + timedelta(minutes=10)).isoformat()},
            ],
        }
    ]
    df = build_leakage_safe_target_frame(records, "DELIVERED_AFTER_ACTION")
    assert len(df) == 1
    assert int(df.iloc[0]["prior_event_count"]) == 1  # Future event dropped
    assert int(df.iloc[0]["label"]) == 0  # REATTEMPT_SCHEDULED never treated as DELIVERED

    readiness = check_recovery_readiness(df, "DELIVERED_AFTER_ACTION")
    assert readiness.readiness_status == "NOT_READY"

    report = train_recovery_target(df, "DELIVERED_AFTER_ACTION", tmp_path)
    assert report["readiness_status"] == "NOT_READY"
    assert not (tmp_path / "delivered_after_action_model.joblib").exists()


def test_linucb_readiness_and_policy_filtering() -> None:
    bandit = LinUCBBandit(alpha=0.25, min_training_samples=5)
    ctx = DecisionContextV1(
        brand_id="b1",
        ndr_reason="ADDRESS_ISSUE",
        payment_mode="COD",
        attempt_no=1,
        customer_engaged=True,
        pincode_prefix2="40",
        city="Mumbai",
        hour_ist=14,
        dow_ist=2,
    )
    not_ready = bandit.recommend(ctx, ["REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW"])
    assert not_ready.readiness_status == "NOT_READY"
    assert not_ready.recommended_action is None

    for i in range(5):
        bandit.update(ctx, "REQUEST_ADDRESS_CONFIRMATION", 1.0)
        bandit.update(ctx, "HUMAN_REVIEW", 0.0 if i % 2 == 0 else 0.1)

    rec = bandit.recommend(ctx, ["REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW"])
    assert rec.readiness_status == "READY"
    assert rec.recommended_action in ("REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW")
    assert rec.selection_probability is not None and 0.0 < rec.selection_probability <= 1.0


def test_scheduling_feasibility_sunday_holiday_and_unknown_capacity() -> None:
    # 2026-12-26 is Saturday, 2026-12-27 is Sunday, 2026-12-28 is Monday
    req = ScheduleRecommendRequest(
        brand_id="b1",
        pincode="400001",
        pincode_serviceable=True,
        reference_date_ist=date(2026, 12, 26),
        preferred_date_ist=date(2026, 12, 28),
        preferred_slot="EVENING",
        holidays_ist=[date(2026, 12, 29)],
        known_capacities=[
            KnownSlotCapacityInput(
                service_date_ist=date(2026, 12, 26),
                slot="MORNING",
                total_capacity=5,
                assigned_count=5,
                is_verified=True,
                provenance="OBSERVED",
                source_system="TMS_SYNC",
            )
        ],
        max_window_days=3,
    )
    res = evaluate_schedule_candidates(req)
    assert res.requires_customer_confirmation is True
    assert res.requires_tms_validation is True
    assert res.recommended_candidate is not None
    assert res.recommended_candidate.service_date_ist == date(2026, 12, 28)
    assert res.recommended_candidate.slot == "EVENING"
    assert res.recommended_candidate.availability_status == "NEEDS_TMS_VALIDATION"

    statuses = {(c.service_date_ist, c.slot): c.availability_status for c in res.candidates}
    assert statuses[(date(2026, 12, 27), "MORNING")] == "SUNDAY_EXCLUDED"
    assert statuses[(date(2026, 12, 29), "MORNING")] == "HOLIDAY_EXCLUDED"
    assert statuses[(date(2026, 12, 26), "MORNING")] == "FULL"
    assert "AVAILABLE" not in statuses.values()


def test_fastapi_phases_4_to_6_endpoints() -> None:
    app = create_app()
    with TestClient(app) as client:
        recov = client.post(
            "/predict/recovery",
            json={
                "target": "DELIVERED_AFTER_ACTION",
                "brand": "MockBrand",
                "reason_code": "ADDRESS_ISSUE",
                "payment_mode": "COD",
                "cod_amount": 900,
                "attempt_no": 1,
                "city": "Mumbai",
                "pincode": "400001",
            },
        )
        assert recov.status_code == 200
        assert recov.json()["readiness_status"] == "NOT_READY"
        assert recov.json()["score"] is None

        dec = client.post(
            "/recommend/decision",
            json={
                "context": {
                    "brand_id": "b1",
                    "ndr_reason": "ADDRESS_ISSUE",
                    "payment_mode": "COD",
                    "attempt_no": 1,
                    "customer_engaged": True,
                    "pincode_prefix2": "40",
                    "city": "Mumbai",
                    "hour_ist": 12,
                    "dow_ist": 1,
                },
                "eligible_actions": ["REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW"],
                "authoritative_action": "REQUEST_ADDRESS_CONFIRMATION",
            },
        )
        assert dec.status_code == 200
        assert dec.json()["readiness_status"] == "NOT_READY"
        assert dec.json()["shadow_mode"] is True

        sched = client.post(
            "/schedule/recommend",
            json={"brand_id": "b1", "pincode": "400001", "reference_date_ist": "2026-12-26"},
        )
        assert sched.status_code == 200
        assert sched.json()["ranking_mode"] == "DETERMINISTIC_PREFERENCE_ONLY"
        assert sched.json()["requires_tms_validation"] is True

        diag = client.get("/diagnostics/readiness")
        assert diag.status_code == 200
        assert diag.json()["decision_bandit"]["shadow_mode_enforced"] is True
        assert diag.json()["decision_bandit"]["offline_evaluation_status"] == "INSUFFICIENT_DATA"


def test_recovery_trainer_reproducibility_and_diagnostics_on_isolated_fixture(tmp_path: Path) -> None:
    base_ts = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
    records = []
    for i in range(220):
        is_pos = i % 2 == 0
        records.append(
            {
                "shipment_id": f"ship_test_{i}",
                "brand": "BrandA" if i % 3 == 0 else "BrandB",
                "reason_code": "ADDRESS_ISSUE" if is_pos else "CUSTOMER_REFUSED",
                "payment_mode": "PREPAID" if is_pos else "COD",
                "cod_amount": 0 if is_pos else 1200,
                "attempt_no": 1 if is_pos else 3,
                "city": "Mumbai",
                "pincode": "400001",
                "action_attempted": "REQUEST_ADDRESS_CONFIRMATION" if is_pos else "HUMAN_REVIEW",
                "prediction_timestamp": (base_ts + timedelta(minutes=i)).isoformat(),
                "label_delivered_after_action": 1 if is_pos else 0,
                "provenance": "OBSERVED",
                "verification_status": "VERIFIED",
                "events": [],
            }
        )
    df = build_leakage_safe_target_frame(records, "DELIVERED_AFTER_ACTION")
    r1 = train_recovery_target(df, "DELIVERED_AFTER_ACTION", tmp_path / "run1", seed=42)
    r2 = train_recovery_target(df, "DELIVERED_AFTER_ACTION", tmp_path / "run2", seed=42)
    assert r1["readiness_status"] == "READY"
    assert "random_forest" in r1["models"]
    assert "roc_auc" in r1["models"]["logistic_regression"]
    assert r1["models"] == r2["models"]


def test_linucb_offline_evaluation_safeguards() -> None:
    ctx = DecisionContextV1(
        brand_id="b1",
        ndr_reason="ADDRESS_ISSUE",
        payment_mode="COD",
        attempt_no=1,
        customer_engaged=True,
        pincode_prefix2="40",
        city="Mumbai",
        hour_ist=12,
        dow_ist=2,
    )
    small = evaluate_linucb_offline(
        [
            OfflineDecisionRecord(
                context=ctx,
                eligible_actions=["REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW"],
                executed_action="REQUEST_ADDRESS_CONFIRMATION",
                verified_reward=1.0,
                decided_at_iso="2026-12-20T10:00:00Z",
                selection_probability=0.5,
            )
        ]
    )
    assert small["ope_status"] == "INSUFFICIENT_DATA"

    many = [
        OfflineDecisionRecord(
            context=ctx,
            eligible_actions=["REQUEST_ADDRESS_CONFIRMATION", "HUMAN_REVIEW"],
            executed_action="REQUEST_ADDRESS_CONFIRMATION" if i % 2 == 0 else "HUMAN_REVIEW",
            verified_reward=1.0 if i % 2 == 0 else -0.5,
            decided_at_iso=f"2026-12-{(i % 20) + 1:02d}T10:00:00Z",
            selection_probability=0.5,
        )
        for i in range(110)
    ]
    ope = evaluate_linucb_offline(many)
    assert ope["ope_status"] == "EVALUATED"
    assert ope["ips_valid"] is True
    assert ope["ips_estimated_reward"] is not None
