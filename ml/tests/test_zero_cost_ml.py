"""Phase I: Zero-cost ML advancement tests (LaDe adapter, simulator, recovery experiment, LinUCB, governance)."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from reroutepilot_ml.data.lade_adapter import (
    load_lade_delivery_slice,
    run_lade_public_research_experiment,
)
from reroutepilot_ml.models.recovery_trainer import check_recovery_readiness
from reroutepilot_ml.simulation.linucb_experiment import run_linucb_offline_experiment
from reroutepilot_ml.simulation.recovery_experiment import run_recovery_prediction_experiment
from reroutepilot_ml.simulation.recovery_simulator import (
    SimulationConfig,
    generate_simulated_recovery_dataset,
    get_eligible_actions,
    simulate_outcome_for_action,
)


def test_lade_adapter_validation_dedup_and_provenance(tmp_path: Path) -> None:
    csv_file = tmp_path / "lade_test.csv"
    csv_file.write_text(
        "\n".join(
            [
                "order_id,region_id,city,courier_id,lng,lat,aoi_id,aoi_type,accept_time,accept_gps_time,accept_gps_lng,accept_gps_lat,delivery_time,delivery_gps_time,delivery_gps_lng,delivery_gps_lat,ds",
                "101,86,Yantai,1,121.4,37.3,10,14,06-18 08:00:00,06-18 08:00:00,121.4,37.3,06-18 09:30:00,06-18 09:30:00,121.4,37.3,0618",
                "101,86,Yantai,1,121.4,37.3,10,14,06-18 08:00:00,06-18 08:00:00,121.4,37.3,06-18 09:30:00,06-18 09:30:00,121.4,37.3,0618",
                "102,86,,1,121.4,37.3,10,14,06-18 08:00:00,06-18 08:00:00,121.4,37.3,06-18 09:30:00,06-18 09:30:00,121.4,37.3,0618",
                "103,86,Yantai,1,121.4,37.3,10,14,06-18 10:00:00,06-18 10:00:00,121.4,37.3,06-18 09:00:00,06-18 09:00:00,121.4,37.3,0618",
            ]
        ),
        encoding="utf-8",
    )

    summary = load_lade_delivery_slice(csv_file, max_rows=10)
    assert summary.provenance == "PUBLIC_RESEARCH"
    assert summary.license == "apache-2.0"
    assert summary.valid_records == 1
    assert summary.duplicate_records == 1
    assert summary.rejected_records == 2
    assert summary.compatible_with_ndr_recovery_target is False
    assert "ndr_reason_code" in summary.missing_fields_for_ndr_rescue


def test_lade_public_research_experiment_on_real_sample(tmp_path: Path) -> None:
    sample_csv = Path(__file__).resolve().parents[1] / "data" / "public_research" / "lade_delivery_sample.csv"
    out_json = tmp_path / "lade_report.json"
    report = run_lade_public_research_experiment(sample_csv, output_json_path=out_json, max_rows=200)
    assert report["provenance"] == "PUBLIC_RESEARCH"
    assert report["compatible_with_ndr_recovery_target"] is False
    assert report["experiment"]["operationally_validated"] is False
    assert out_json.exists()


def test_simulator_reproducibility_validation_and_policy_rules() -> None:
    with pytest.raises(ValueError):
        SimulationConfig(execution_failure_rate=1.5).validate()

    r1 = generate_simulated_recovery_dataset(SimulationConfig(seed=77, n_shipments=50))
    r2 = generate_simulated_recovery_dataset(SimulationConfig(seed=77, n_shipments=50))
    assert r1 == r2
    assert all(rec["provenance"] == "SIMULATED" for rec in r1)

    # Opt-out blocks reattempt & address updates
    elig_opt_out = get_eligible_actions("OPT_OUT", "COD", opted_out=True, requested_sunday=False, human_support_requested=False)
    assert elig_opt_out == ["OPT_OUT", "NO_ACTION"]

    # Sunday exclusion blocks SCHEDULE_REATTEMPT
    elig_sun = get_eligible_actions("CUSTOMER_NOT_REACHABLE", "COD", opted_out=False, requested_sunday=True, human_support_requested=False)
    assert "SCHEDULE_REATTEMPT" not in elig_sun

    blocked = simulate_outcome_for_action(
        np.random.default_rng(1),
        "CUSTOMER_NOT_REACHABLE",
        "COD",
        1,
        "SCHEDULE_REATTEMPT",
        elig_sun,
        opted_out=False,
        requested_sunday=True,
        config=SimulationConfig(),
    )
    assert blocked["action_eligible"] is False
    assert blocked["final_outcome"] == "POLICY_BLOCKED"


def test_recovery_experiment_leakage_free_and_not_operationally_validated(tmp_path: Path) -> None:
    out_json = tmp_path / "rec_exp.json"
    report = run_recovery_prediction_experiment(seed=42, n_shipments=300, output_json_path=out_json)
    assert report["provenance"] == "SIMULATED"
    assert report["operationally_validated"] is False
    assert report["leakage_checks"]["post_outcome_fields_excluded"] is True
    assert report["leakage_checks"]["shipment_group_overlap_train_val"] == 0
    assert report["leakage_checks"]["shipment_group_overlap_train_test"] == 0
    assert report["leakage_checks"]["shipment_group_overlap_val_test"] == 0
    assert len(report["model_comparisons"]) == 5
    assert out_json.exists()


def test_linucb_offline_experiment_valid_propensities_and_safety(tmp_path: Path) -> None:
    out_json = tmp_path / "linucb_exp.json"
    report = run_linucb_offline_experiment(seeds=(42, 43), n_decisions=150, output_json_path=out_json)
    assert report["provenance"] == "SIMULATED"
    assert report["operationally_validated"] is False
    assert report["autonomous_execution_enabled"] is False
    for seed_res in report["per_seed_results"]:
        assert seed_res["propensity_diagnostics"]["effective_sample_size_det"] >= 0.0
    for log in report["sample_decision_logs"]:
        assert log["provenance"] == "SIMULATED"
        assert log["selected_action"] in log["eligible_actions"]
        assert 0.0 < log["propensity"] <= 1.0
        probs = log["action_probabilities"]
        assert set(probs.keys()) == set(log["eligible_actions"])
        assert abs(sum(probs.values()) - 1.0) < 1e-4
        assert abs(probs[log["selected_action"]] - log["propensity"]) < 1e-6


def test_governance_simulated_and_public_records_cannot_satisfy_operational_gate() -> None:
    # Even 300 SIMULATED or PUBLIC_RESEARCH records with VERIFIED status must stay NOT_READY
    fake_rows = [
        {
            "provenance": "SIMULATED" if i < 200 else "PUBLIC_RESEARCH",
            "verification_status": "VERIFIED",
            "target": 1 if i % 2 == 0 else 0,
        }
        for i in range(300)
    ]
    df = pd.DataFrame(fake_rows)
    readiness = check_recovery_readiness(df, "DELIVERED_AFTER_ACTION")
    assert readiness.readiness_status == "NOT_READY"
    assert readiness.observed_verified_count == 0


def test_simulation_recovery_artifact_save_reload_and_fastapi_inference(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from reroutepilot_ml.inference.app import create_app

    artifact_dir = tmp_path / "artifacts"
    recovery_dir = artifact_dir / "recovery"
    run_recovery_prediction_experiment(
        seed=42,
        n_shipments=400,
        artifact_dir=recovery_dir,
    )
    assert (recovery_dir / "sim_model.joblib").exists()
    assert (recovery_dir / "sim_metadata.json").exists()

    with TestClient(create_app(artifacts_root=artifact_dir)) as client:
        res = client.post(
            "/predict/recovery/simulate",
            json={
                "brand": "DEMO_APPAREL",
                "ndr_reason": "CUSTOMER_NOT_REACHABLE",
                "payment_mode": "COD",
                "cod_amount": 999,
                "attempt_no": 1,
                "city": "Bengaluru",
                "pincode": "560001",
                "recovery_action": "SCHEDULE_REATTEMPT",
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["predicted_outcome"] in ("DELIVERED", "RTO")
        assert 0.0 <= body["recovery_probability"] <= 1.0
        assert body["status"] == "ACTIVE_SIMULATION_TRAINED"
        assert body["operationally_validated"] is False
        assert len(body["feature_explanations"]) >= 3

    # Missing artifact is handled safely with 503
    empty_dir = tmp_path / "empty_artifacts"
    with TestClient(create_app(artifacts_root=empty_dir)) as empty_client:
        missing_res = empty_client.post("/predict/recovery/simulate", json={})
        assert missing_res.status_code == 503


def test_linucb_simulation_learning_loop_and_persistence(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from reroutepilot_ml.inference.app import create_app

    artifact_dir = tmp_path / "artifacts"
    with TestClient(create_app(artifacts_root=artifact_dir)) as client:
        step1 = client.post(
            "/bandit/simulate/step",
            json={"scenario": "ADDRESS_ISSUE", "payment_mode": "COD", "attempt_no": 1, "seed": 42},
        )
        assert step1.status_code == 200
        s1 = step1.json()
        assert s1["selected_action"] in s1["eligible_actions"]
        assert s1["parameter_updated"] is True
        assert s1["persisted"] is True
        assert s1["state"]["sample_count"] == 1
        assert s1["state"]["status"] == "ACTIVE_LEARNING_IN_SIMULATION"

        batch = client.post("/bandit/simulate/batch", json={"n_steps": 15, "seed": 42})
        assert batch.status_code == 200
        assert batch.json()["state"]["sample_count"] == 16

    # Reload new FastAPI app from persisted linucb_sim_state.json
    with TestClient(create_app(artifacts_root=artifact_dir)) as reloaded_client:
        state_res = reloaded_client.get("/bandit/simulate/state")
        assert state_res.status_code == 200
        assert state_res.json()["sample_count"] == 16
        assert len(state_res.json()["recent_history"]) == 15
