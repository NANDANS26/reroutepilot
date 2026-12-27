"""Reproducible zero-cost ML experiment runner (LaDe public research + synthetic simulation + recovery + LinUCB)."""

from __future__ import annotations

from pathlib import Path

from reroutepilot_ml.data.lade_adapter import run_lade_public_research_experiment
from reroutepilot_ml.simulation.linucb_experiment import run_linucb_offline_experiment
from reroutepilot_ml.simulation.recovery_experiment import run_recovery_prediction_experiment


def main() -> None:
    ml_root = Path(__file__).resolve().parents[1]
    research_dir = ml_root / "artifacts" / "research"

    lade_csv = ml_root / "data" / "public_research" / "lade_delivery_sample.csv"
    if lade_csv.exists():
        run_lade_public_research_experiment(
            csv_path=lade_csv,
            output_json_path=research_dir / "lade_research_latest.json",
            max_rows=500,
            seed=42,
        )

    run_recovery_prediction_experiment(
        seed=42,
        n_shipments=10_500,
        simulated_jsonl_path=ml_root / "data" / "simulated" / "recovery_sim_seed42.jsonl",
        output_json_path=research_dir / "recovery_experiment_latest.json",
        artifact_dir=ml_root / "artifacts" / "recovery",
    )

    run_linucb_offline_experiment(
        seeds=(42, 43, 44),
        n_decisions=1200,
        alpha=0.20,
        epsilon=0.05,
        output_json_path=research_dir / "linucb_experiment_latest.json",
        output_bandit_path=ml_root / "artifacts" / "decision" / "linucb_sim_state.json",
    )


if __name__ == "__main__":
    main()
