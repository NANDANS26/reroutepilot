"""Tests for Recovery Prediction & LinUCB readiness hardening."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from reroutepilot_ml.inference.app import create_app
from reroutepilot_ml.models.linucb import LinUCBBandit
from reroutepilot_ml.schemas.decision import DecisionContextV1
from reroutepilot_ml.simulation.recovery_experiment import (
    predict_simulated_recovery,
    run_recovery_prediction_experiment,
)


def _sample_ctx() -> DecisionContextV1:
    return DecisionContextV1(
        brand_id="DEMO_APPAREL",
        ndr_reason="CUSTOMER_NOT_REACHABLE",
        payment_mode="COD",
        attempt_no=1,
        customer_engaged=True,
        pincode_prefix2="56",
        city="Bengaluru",
        hour_ist=14,
        dow_ist=2,
    )


def test_linucb_regularization_provenance_and_persistence(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        LinUCBBandit(lambda_reg=0.0)

    bandit = LinUCBBandit(alpha=0.2, lambda_reg=2.0, min_training_samples=1, provenance="OBSERVED")
    ctx = _sample_ctx()
    with pytest.raises(ValueError):
        bandit.update(ctx, "SCHEDULE_REATTEMPT", 1.0, source_provenance="SIMULATED")

    bandit.update(ctx, "SCHEDULE_REATTEMPT", 1.0, source_provenance="OBSERVED")
    digest_before = bandit.state_digest()
    save_path = tmp_path / "bandit.json"
    bandit.save(save_path)

    loaded = LinUCBBandit.load(save_path)
    assert loaded.lambda_reg == 2.0
    assert loaded.provenance == "OBSERVED"
    assert loaded.state_digest() == digest_before

    rec = loaded.recommend(ctx, ["SCHEDULE_REATTEMPT", "UPDATE_ADDRESS"])
    assert rec.readiness_status == "READY"
    assert rec.recommended_action in ("SCHEDULE_REATTEMPT", "UPDATE_ADDRESS")

    loaded.reset()
    assert loaded.sample_count == 0
    assert loaded.cumulative_reward == 0.0


def test_recovery_experiment_subgroups_calibration_and_latency(tmp_path: Path) -> None:
    art_dir = tmp_path / "recovery"
    report = run_recovery_prediction_experiment(
        seed=42,
        n_shipments=600,
        artifact_dir=art_dir,
    )
    model_names = {m["model_name"] for m in report["model_comparisons"]}
    assert "logistic_regression" in model_names
    assert "random_forest" in model_names
    assert "hist_gradient_boosting" in model_names
    assert "deterministic_heuristic" in model_names
    assert "majority_baseline" in model_names
    assert "raw" in report["calibration_comparison"]
    assert "sigmoid" in report["calibration_comparison"]
    assert "isotonic" in report["calibration_comparison"]
    assert "by_ndr_reason" in report["subgroup_metrics"]
    assert "by_payment_mode" in report["subgroup_metrics"]

    import joblib
    import json

    model = joblib.load(art_dir / "sim_model.joblib")
    meta = json.loads((art_dir / "sim_metadata.json").read_text(encoding="utf-8"))
    pred = predict_simulated_recovery(
        model,
        meta,
        {
            "brand": "DEMO_APPAREL",
            "ndr_reason": "CUSTOMER_NOT_REACHABLE",
            "payment_mode": "COD",
            "city": "Bengaluru",
            "pincode": "560001",
            "recovery_action": "SCHEDULE_REATTEMPT",
            "cod_amount": 999,
            "attempt_no": 1,
        },
    )
    assert pred["latency_ms"] >= 0.0
    assert pred["predicted_at"]
    assert pred["provenance"] == "SIMULATED"
    assert pred["operationally_validated"] is False
    assert abs((pred["delivery_probability"] + pred["rto_probability"]) - 1.0) < 1e-3
    assert pred["feature_schema_version"] == "recovery-features-v1"
    assert pred["artifact_checksum"]
    assert "not a guaranteed delivery outcome" in pred["uncertainty_note"]


def test_diagnostics_readiness_exposes_granular_stages() -> None:
    app = create_app()
    with TestClient(app) as client:
        res = client.get("/diagnostics/readiness")
        assert res.status_code == 200
        body = res.json()
        assert len(body["recovery_prediction_stages"]) == 7
        assert body["recovery_prediction_stages"]["operational_promotion_ready"] is False
        assert len(body["decision_bandit_stages"]) == 9
        assert body["decision_bandit_stages"]["operational_shadow_or_active_ready"] is False


def test_linucb_corrupted_state_recovery_and_e2e_simulation(tmp_path: Path) -> None:
    bad_path = tmp_path / "corrupted_bandit.json"
    bad_path.write_text("{not valid json", encoding="utf-8")
    recovered = LinUCBBandit.load_safe(bad_path, alpha=0.20, lambda_reg=1.0, provenance="SIMULATED")
    assert recovered.sample_count == 0
    assert recovered.lambda_reg == 1.0

    app = create_app()
    with TestClient(app) as client:
        sim_res = client.post("/simulation/run", json={"n_scenarios": 11, "seed": 42})
        assert sim_res.status_code == 200
        sim_body = sim_res.json()
        assert sim_body["n_scenarios"] == 11
        assert sim_body["provenance"] == "SIMULATED"
        assert sim_body["operationally_validated"] is False
        assert sim_body["policy_violations"] == 0
        assert len(sim_body["traces"]) == 11


def test_three_dimension_readiness_and_integrity_failure(tmp_path: Path) -> None:
    # 1. Valid artifacts: simulation READY/ACTIVE, deployment READY, operational PENDING_EXTERNAL_DATA
    app = create_app()
    with TestClient(app) as client:
        res = client.get("/diagnostics/readiness")
        assert res.status_code == 200
        v2 = res.json()["readiness_v2"]
        rec = v2["recovery_prediction"]
        lin = v2["linucb_bandit"]

        assert rec["simulation_status"] == "READY"
        assert rec["deployment_engineering_status"] == "READY"
        assert rec["operational_promotion_status"] == "PENDING_EXTERNAL_DATA"
        assert rec["dataset_provenance"] == "SIMULATED"

        assert lin["simulation_status"] == "ACTIVE"
        assert lin["deployment_engineering_status"] == "READY"
        assert lin["operational_promotion_status"] == "PENDING_EXTERNAL_DATA"
        assert lin["operational_checks"]["beats_or_matches_deterministic_baseline"] is False
        assert any("Deterministic baseline" in w for w in lin["warnings"])

    # 2. Failed artifact integrity (tampered checksum / missing artifacts)
    import shutil
    import json

    tampered_root = tmp_path / "artifacts"
    (tampered_root / "recovery").mkdir(parents=True)
    (tampered_root / "decision").mkdir(parents=True)
    src_rec = Path(__file__).resolve().parents[1] / "artifacts" / "recovery"
    shutil.copy(src_rec / "sim_model.joblib", tampered_root / "recovery" / "sim_model.joblib")
    meta = json.loads((src_rec / "sim_metadata.json").read_text(encoding="utf-8"))
    meta["artifact_checksum"] = "0000000000000000"
    (tampered_root / "recovery" / "sim_metadata.json").write_text(json.dumps(meta), encoding="utf-8")
    (tampered_root / "decision" / "linucb_sim_state.json").write_text("{bad-json", encoding="utf-8")

    bad_app = create_app(artifacts_root=tampered_root)
    with TestClient(bad_app) as bad_client:
        bad_res = bad_client.get("/diagnostics/readiness")
        assert bad_res.status_code == 200
        bad_v2 = bad_res.json()["readiness_v2"]
        assert bad_v2["recovery_prediction"]["simulation_status"] == "NOT_READY"
        assert bad_v2["recovery_prediction"]["deployment_engineering_status"] == "NOT_READY"
        assert bad_v2["recovery_prediction"]["simulation_checks"]["artifact_checksum_valid"] is False
        assert bad_v2["linucb_bandit"]["simulation_status"] == "NOT_READY"
        assert bad_v2["linucb_bandit"]["deployment_engineering_status"] == "NOT_READY"
        assert bad_v2["linucb_bandit"]["simulation_checks"]["state_checksum_valid"] is False
