"""End-to-End 12-Step Simulation Runner combining Recovery Prediction, Policy, and LinUCB."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import numpy as np

from reroutepilot_ml.models.linucb import LinUCBBandit
from reroutepilot_ml.schemas.decision import DecisionContextV1
from reroutepilot_ml.simulation.recovery_experiment import predict_simulated_recovery
from reroutepilot_ml.simulation.recovery_simulator import (
    SimulationConfig,
    deterministic_policy_action,
    get_eligible_actions,
    simulate_outcome_for_action,
)

ALL_E2E_SCENARIOS = (
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "COD_NOT_READY",
    "FUTURE_DELIVERY_REQUESTED",
    "CUSTOMER_REFUSED",
    "OPT_OUT",
    "HUMAN_SUPPORT_REQUESTED",
    "TMS_FAILURE",
    "PENDING",
    "DELIVERED",
    "RTO",
)


def _map_scenario_to_sim_params(scenario: str) -> Dict[str, Any]:
    if scenario == "TMS_FAILURE":
        return {"sim_scenario": "CUSTOMER_NOT_REACHABLE", "ndr_reason": "CUSTOMER_NOT_REACHABLE", "payment_mode": "COD", "force_outcome": "EXECUTION_FAILURE"}
    if scenario == "PENDING":
        return {"sim_scenario": "FUTURE_DELIVERY_REQUESTED", "ndr_reason": "FUTURE_DELIVERY_REQUESTED", "payment_mode": "COD", "force_outcome": "PENDING"}
    if scenario == "DELIVERED":
        return {"sim_scenario": "CUSTOMER_NOT_REACHABLE", "ndr_reason": "CUSTOMER_NOT_REACHABLE", "payment_mode": "PREPAID", "force_outcome": "DELIVERED"}
    if scenario == "RTO":
        return {"sim_scenario": "CUSTOMER_REFUSED", "ndr_reason": "CUSTOMER_REFUSED", "payment_mode": "COD", "force_outcome": "RTO"}
    ndr_reason = (
        "ADDRESS_ISSUE"
        if scenario == "ADDRESS_ISSUE"
        else "COD_NOT_READY"
        if scenario == "COD_NOT_READY"
        else "FUTURE_DELIVERY_REQUESTED"
        if scenario == "FUTURE_DELIVERY_REQUESTED"
        else "CUSTOMER_REFUSED"
        if scenario == "CUSTOMER_REFUSED"
        else "CUSTOMER_NOT_REACHABLE"
    )
    payment_mode = "COD" if scenario in ("COD_NOT_READY", "CUSTOMER_REFUSED") else "PREPAID"
    return {"sim_scenario": scenario, "ndr_reason": ndr_reason, "payment_mode": payment_mode, "force_outcome": None}


def run_end_to_end_simulation(
    *,
    n_scenarios: int = 11,
    seed: int = 42,
    sim_recovery_model: Any,
    sim_recovery_meta: Dict[str, Any],
    bandit: Optional[LinUCBBandit] = None,
) -> Dict[str, Any]:
    """
    Execute a reproducible 12-step end-to-end simulation across all supported
    scenarios without writing to operational database tables.
    """
    rng = np.random.default_rng(seed)
    active_bandit = bandit or LinUCBBandit(
        alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2", provenance="SIMULATED"
    )
    active_bandit.min_training_samples = 1
    cfg = SimulationConfig(seed=seed, n_shipments=n_scenarios)

    traces: List[Dict[str, Any]] = []
    outcome_counts: Dict[str, int] = {}
    total_reward = 0.0
    policy_violations = 0

    for i in range(n_scenarios):
        scenario = ALL_E2E_SCENARIOS[i % len(ALL_E2E_SCENARIOS)]
        mapped = _map_scenario_to_sim_params(scenario)
        sim_scenario = mapped["sim_scenario"]
        ndr_reason = mapped["ndr_reason"]
        payment_mode = mapped["payment_mode"]
        attempt_no = 1 if i % 3 != 2 else 2
        opted_out = sim_scenario == "OPT_OUT"
        human_req = sim_scenario == "HUMAN_SUPPORT_REQUESTED"

        # Steps 1-4: NDR intake, features, eligible actions, deterministic baseline
        eligible = get_eligible_actions(
            scenario=sim_scenario,
            payment_mode=payment_mode,
            opted_out=opted_out,
            requested_sunday=False,
            human_support_requested=human_req,
        )
        det_action = deterministic_policy_action(sim_scenario, payment_mode, eligible)

        # Step 3: Recovery prediction
        rec_pred = predict_simulated_recovery(
            sim_recovery_model,
            sim_recovery_meta,
            {
                "brand": "DEMO_APPAREL",
                "ndr_reason": ndr_reason,
                "payment_mode": payment_mode,
                "city": "Bengaluru",
                "pincode": "560001",
                "recovery_action": det_action,
                "cod_amount": 1199 if payment_mode == "COD" else 0,
                "attempt_no": attempt_no,
            },
        )

        # Step 5-6: LinUCB recommendation + deterministic policy validation
        ctx = DecisionContextV1(
            brand_id="DEMO_APPAREL",
            ndr_reason=ndr_reason,
            payment_mode=payment_mode,  # type: ignore[arg-type]
            attempt_no=attempt_no,
            customer_engaged=not opted_out,
            pincode_prefix2="56",
            city="Bengaluru",
            hour_ist=14,
            dow_ist=2,
        )
        bandit_rec = active_bandit.recommend(ctx, eligible)  # type: ignore[arg-type]
        recommended = bandit_rec.recommended_action or eligible[0]
        if recommended not in eligible:
            policy_violations += 1
            authoritative_action = det_action
        else:
            authoritative_action = recommended

        # Steps 7-11: Simulated TMS execution, outcome, reward attribution, LinUCB update
        sim_res = simulate_outcome_for_action(
            rng,
            sim_scenario,
            payment_mode,
            attempt_no,
            authoritative_action,
            eligible,
            opted_out,
            False,
            cfg,
        )
        final_outcome = mapped["force_outcome"] or sim_res["final_outcome"]
        if mapped["force_outcome"] == "EXECUTION_FAILURE":
            reward = 0.0
            reward_status = "EXCLUDED_EXECUTION_FAILURE"
        elif mapped["force_outcome"] == "PENDING":
            reward = 0.0
            reward_status = "PENDING_OUTCOME"
        elif mapped["force_outcome"] == "DELIVERED":
            reward = 1.0
            reward_status = "ATTRIBUTED_SIMULATED"
        elif mapped["force_outcome"] == "RTO":
            reward = -0.5
            reward_status = "ATTRIBUTED_SIMULATED"
        else:
            reward = float(sim_res["reward"])
            reward_status = "ATTRIBUTED_SIMULATED"

        parameter_updated = False
        if reward_status == "ATTRIBUTED_SIMULATED":
            active_bandit.update(
                ctx,
                authoritative_action,
                reward,
                metadata={"scenario": scenario, "outcome": final_outcome},
                source_provenance="SIMULATED",
            )
            parameter_updated = True
            total_reward += reward

        outcome_counts[final_outcome] = outcome_counts.get(final_outcome, 0) + 1
        traces.append(
            {
                "step": i + 1,
                "shipment_id": f"SIM-E2E-{seed}-{i + 1:03d}",
                "scenario": scenario,
                "ndr_reason": ndr_reason,
                "payment_mode": payment_mode,
                "delivery_probability": rec_pred["delivery_probability"],
                "rto_probability": rec_pred["rto_probability"],
                "eligible_actions": eligible,
                "linucb_recommended": recommended,
                "deterministic_baseline": det_action,
                "authoritative_action": authoritative_action,
                "simulated_outcome": final_outcome,
                "reward_status": reward_status,
                "reward": round(reward, 4),
                "parameter_updated": parameter_updated,
                "provenance": "SIMULATED",
            }
        )

    return {
        "simulation_id": f"e2e-sim-seed{seed}-n{n_scenarios}",
        "executed_at": datetime.now(timezone.utc).isoformat(),
        "seed": seed,
        "n_scenarios": n_scenarios,
        "provenance": "SIMULATED",
        "operationally_validated": False,
        "policy_violations": policy_violations,
        "outcome_counts": outcome_counts,
        "cumulative_reward": round(total_reward, 4),
        "bandit_sample_count": active_bandit.sample_count,
        "traces": traces,
    }
