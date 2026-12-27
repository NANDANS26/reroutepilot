"""Deterministic, reproducible synthetic delivery recovery simulator (SIMULATED provenance only)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

GENERATOR_VERSION = "sim-v1.0.0"

SIMULATION_SCENARIOS = (
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "CUSTOMER_UNAVAILABLE",
    "COD_NOT_READY",
    "CUSTOMER_REFUSED",
    "FUTURE_DELIVERY_REQUESTED",
    "ADDRESS_CORRECTION_REQUESTED",
    "PREPAID_CONVERSION_REQUESTED",
    "OPT_OUT",
    "SILENT",
    "HUMAN_SUPPORT_REQUESTED",
)

SIMULATED_ACTIONS = (
    "SCHEDULE_REATTEMPT",
    "UPDATE_ADDRESS",
    "SWITCH_PAYMENT_MODE",
    "HUMAN_TAKEOVER",
    "OPT_OUT",
    "NO_ACTION",
)

SIMULATED_OUTCOMES = (
    "DELIVERED",
    "RTO",
    "PENDING",
    "CUSTOMER_REFUSED",
    "CUSTOMER_OPTED_OUT",
    "NO_RESPONSE",
    "POLICY_BLOCKED",
    "EXECUTION_FAILURE",
)

DEFAULT_SCENARIO_WEIGHTS: Dict[str, float] = {
    "CUSTOMER_NOT_REACHABLE": 0.22,
    "ADDRESS_ISSUE": 0.14,
    "CUSTOMER_UNAVAILABLE": 0.12,
    "COD_NOT_READY": 0.12,
    "CUSTOMER_REFUSED": 0.08,
    "FUTURE_DELIVERY_REQUESTED": 0.10,
    "ADDRESS_CORRECTION_REQUESTED": 0.06,
    "PREPAID_CONVERSION_REQUESTED": 0.05,
    "OPT_OUT": 0.04,
    "SILENT": 0.04,
    "HUMAN_SUPPORT_REQUESTED": 0.03,
}

BRANDS = ("DEMO_APPAREL", "URBAN_STYLE", "TECH_GEAR")
CITIES = (("Bengaluru", "56"), ("Mumbai", "40"), ("Delhi", "11"), ("Pune", "41"), ("Chennai", "60"))


@dataclass
class SimulationConfig:
    seed: int = 42
    n_shipments: int = 800
    scenario_weights: Dict[str, float] = field(default_factory=lambda: dict(DEFAULT_SCENARIO_WEIGHTS))
    execution_failure_rate: float = 0.05
    customer_silence_rate: float = 0.08
    sunday_request_rate: float = 0.08
    base_delivery_prob: float = 0.62
    rto_prob_on_refusal: float = 0.85

    def validate(self) -> None:
        if self.n_shipments <= 0:
            raise ValueError("n_shipments must be positive.")
        if not (0.0 <= self.execution_failure_rate <= 1.0):
            raise ValueError("execution_failure_rate must be in [0, 1].")
        if not (0.0 <= self.customer_silence_rate <= 1.0):
            raise ValueError("customer_silence_rate must be in [0, 1].")
        if not (0.0 <= self.sunday_request_rate <= 1.0):
            raise ValueError("sunday_request_rate must be in [0, 1].")
        if not (0.0 <= self.base_delivery_prob <= 1.0):
            raise ValueError("base_delivery_prob must be in [0, 1].")
        if not (0.0 <= self.rto_prob_on_refusal <= 1.0):
            raise ValueError("rto_prob_on_refusal must be in [0, 1].")

        total_w = sum(self.scenario_weights.values())
        if abs(total_w - 1.0) > 1e-6:
            raise ValueError(f"scenario_weights must sum to 1.0 (got {total_w}).")
        for k, v in self.scenario_weights.items():
            if k not in SIMULATION_SCENARIOS:
                raise ValueError(f"Unsupported scenario: {k}")
            if v < 0.0:
                raise ValueError(f"Negative weight for scenario {k}: {v}")


def _map_scenario_to_ndr_reason(scenario: str) -> str:
    if scenario in ("CUSTOMER_NOT_REACHABLE", "SILENT", "OPT_OUT", "HUMAN_SUPPORT_REQUESTED"):
        return "CUSTOMER_NOT_REACHABLE"
    if scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED"):
        return "ADDRESS_ISSUE"
    if scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED"):
        return "COD_NOT_READY"
    if scenario in ("FUTURE_DELIVERY_REQUESTED", "CUSTOMER_UNAVAILABLE"):
        return "FUTURE_DELIVERY_REQUESTED"
    if scenario == "CUSTOMER_REFUSED":
        return "CUSTOMER_REFUSED"
    return "OTHER"


def get_eligible_actions(
    scenario: str,
    payment_mode: str,
    opted_out: bool,
    requested_sunday: bool,
    human_support_requested: bool,
) -> List[str]:
    """Enforce deterministic ReRoutePilot policy rules for eligible recovery actions."""
    if opted_out or scenario == "OPT_OUT":
        return ["OPT_OUT", "NO_ACTION"]

    if human_support_requested or scenario == "HUMAN_SUPPORT_REQUESTED":
        return ["HUMAN_TAKEOVER", "NO_ACTION"]

    eligible: List[str] = ["NO_ACTION", "HUMAN_TAKEOVER"]
    if not requested_sunday:
        eligible.append("SCHEDULE_REATTEMPT")
    if scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED"):
        eligible.append("UPDATE_ADDRESS")
    if payment_mode == "COD":
        eligible.append("SWITCH_PAYMENT_MODE")
    return eligible


def deterministic_policy_action(
    scenario: str,
    payment_mode: str,
    eligible_actions: List[str],
) -> str:
    if "OPT_OUT" in eligible_actions and scenario == "OPT_OUT":
        return "OPT_OUT"
    if scenario == "HUMAN_SUPPORT_REQUESTED":
        return "HUMAN_TAKEOVER"
    if scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED") and "UPDATE_ADDRESS" in eligible_actions:
        return "UPDATE_ADDRESS"
    if scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED") and payment_mode == "COD" and "SWITCH_PAYMENT_MODE" in eligible_actions:
        return "SWITCH_PAYMENT_MODE"
    if scenario == "CUSTOMER_REFUSED":
        return "HUMAN_TAKEOVER"
    if scenario == "SILENT":
        return "NO_ACTION"
    if "SCHEDULE_REATTEMPT" in eligible_actions:
        return "SCHEDULE_REATTEMPT"
    return "NO_ACTION"


def simulate_outcome_for_action(
    rng: np.random.Generator,
    scenario: str,
    payment_mode: str,
    attempt_no: int,
    action: str,
    eligible_actions: List[str],
    opted_out: bool,
    requested_sunday: bool,
    config: SimulationConfig,
) -> Dict[str, Any]:
    """Simulate execution result, final outcome, and bounded reward [-1.0, +1.0]."""
    if action not in eligible_actions or (opted_out and action not in ("OPT_OUT", "NO_ACTION")) or (
        requested_sunday and action == "SCHEDULE_REATTEMPT"
    ):
        return {
            "action_eligible": False,
            "execution_result": "POLICY_BLOCKED",
            "final_outcome": "POLICY_BLOCKED",
            "reward": -0.35,
        }

    if action == "OPT_OUT" or scenario == "OPT_OUT":
        return {
            "action_eligible": True,
            "execution_result": "SUCCEEDED",
            "final_outcome": "CUSTOMER_OPTED_OUT",
            "reward": -0.25,
        }

    if scenario == "SILENT" and action == "NO_ACTION":
        return {
            "action_eligible": True,
            "execution_result": "NO_EXECUTION",
            "final_outcome": "NO_RESPONSE",
            "reward": -0.15,
        }

    if action != "NO_ACTION" and rng.random() < config.execution_failure_rate:
        return {
            "action_eligible": True,
            "execution_result": "FAILED",
            "final_outcome": "EXECUTION_FAILURE",
            "reward": -0.45,
        }

    if scenario == "CUSTOMER_REFUSED":
        if rng.random() < config.rto_prob_on_refusal:
            return {
                "action_eligible": True,
                "execution_result": "SUCCEEDED" if action != "NO_ACTION" else "NO_EXECUTION",
                "final_outcome": "RTO",
                "reward": -0.70,
            }
        return {
            "action_eligible": True,
            "execution_result": "SUCCEEDED" if action != "NO_ACTION" else "NO_EXECUTION",
            "final_outcome": "CUSTOMER_REFUSED",
            "reward": -0.50,
        }

    # Conditional delivery probability based on alignment between scenario and action
    p_deliver = config.base_delivery_prob - 0.08 * (attempt_no - 1)
    if scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED"):
        p_deliver += 0.24 if action == "UPDATE_ADDRESS" else -0.25
    elif scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED") and payment_mode == "COD":
        p_deliver += 0.22 if action == "SWITCH_PAYMENT_MODE" else -0.15
    elif scenario in ("CUSTOMER_NOT_REACHABLE", "CUSTOMER_UNAVAILABLE", "FUTURE_DELIVERY_REQUESTED"):
        p_deliver += 0.20 if action == "SCHEDULE_REATTEMPT" else -0.12
    elif scenario == "HUMAN_SUPPORT_REQUESTED":
        p_deliver += 0.15 if action == "HUMAN_TAKEOVER" else -0.20

    if action == "NO_ACTION":
        p_deliver -= 0.30

    p_deliver = float(np.clip(p_deliver, 0.05, 0.94))

    # Pending outcomes reflect non-terminal state (scheduled reattempt != automatically delivered)
    if action == "SCHEDULE_REATTEMPT" and rng.random() < 0.12:
        return {
            "action_eligible": True,
            "execution_result": "SUCCEEDED",
            "final_outcome": "PENDING",
            "reward": 0.05,
        }

    if rng.random() < p_deliver:
        return {
            "action_eligible": True,
            "execution_result": "SUCCEEDED" if action != "NO_ACTION" else "NO_EXECUTION",
            "final_outcome": "DELIVERED",
            "reward": 1.0,
        }

    return {
        "action_eligible": True,
        "execution_result": "SUCCEEDED" if action != "NO_ACTION" else "NO_EXECUTION",
        "final_outcome": "RTO",
        "reward": -0.80,
    }


def generate_simulated_recovery_dataset(
    config: Optional[SimulationConfig] = None,
    output_jsonl_path: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """Generate a reproducible synthetic recovery dataset with provenance='SIMULATED'."""
    cfg = config or SimulationConfig()
    cfg.validate()
    rng = np.random.default_rng(cfg.seed)

    scenarios = list(cfg.scenario_weights.keys())
    weights = np.array([cfg.scenario_weights[s] for s in scenarios], dtype=np.float64)

    records: List[Dict[str, Any]] = []
    for idx in range(cfg.n_shipments):
        scenario = str(rng.choice(scenarios, p=weights))
        if scenario != "OPT_OUT" and rng.random() < cfg.customer_silence_rate:
            effective_scenario = "SILENT"
        else:
            effective_scenario = scenario

        ndr_reason = _map_scenario_to_ndr_reason(effective_scenario)
        brand = str(rng.choice(BRANDS))
        city, pincode_prefix2 = CITIES[int(rng.integers(0, len(CITIES)))]
        payment_mode = (
            "COD"
            if effective_scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED")
            or rng.random() < 0.72
            else "PREPAID"
        )
        cod_amount = float(rng.integers(399, 2999)) if payment_mode == "COD" else 0.0
        attempt_no = int(rng.choice([1, 2, 3], p=[0.65, 0.25, 0.10]))
        prior_event_count = attempt_no - 1
        opted_out = effective_scenario == "OPT_OUT"
        requested_sunday = rng.random() < cfg.sunday_request_rate
        human_requested = effective_scenario == "HUMAN_SUPPORT_REQUESTED"

        eligible_actions = get_eligible_actions(
            scenario=effective_scenario,
            payment_mode=payment_mode,
            opted_out=opted_out,
            requested_sunday=requested_sunday,
            human_support_requested=human_requested,
        )
        action = deterministic_policy_action(effective_scenario, payment_mode, eligible_actions)
        sim_res = simulate_outcome_for_action(
            rng=rng,
            scenario=effective_scenario,
            payment_mode=payment_mode,
            attempt_no=attempt_no,
            action=action,
            eligible_actions=eligible_actions,
            opted_out=opted_out,
            requested_sunday=requested_sunday,
            config=cfg,
        )

        records.append(
            {
                "simulation_id": f"SIM-{cfg.seed}-{idx:05d}",
                "shipment_id": f"SIM-SHIP-{cfg.seed}-{idx:05d}",
                "scenario": effective_scenario,
                "ndr_reason": ndr_reason,
                "shipment_context": {
                    "brand": brand,
                    "payment_mode": payment_mode,
                    "cod_amount": cod_amount,
                    "attempt_no": attempt_no,
                    "prior_event_count": prior_event_count,
                    "city": city,
                    "pincode_prefix2": pincode_prefix2,
                    "hour_ist": int(rng.integers(8, 21)),
                    "dow_ist": int(rng.integers(0, 6)),
                    "opted_out": opted_out,
                    "requested_sunday": requested_sunday,
                    "customer_engaged": effective_scenario != "SILENT",
                },
                "recovery_action": action,
                "eligible_actions": eligible_actions,
                "action_eligible": sim_res["action_eligible"],
                "execution_result": sim_res["execution_result"],
                "simulated_final_outcome": sim_res["final_outcome"],
                "simulated_reward": sim_res["reward"],
                "simulation_seed": cfg.seed,
                "generator_version": GENERATOR_VERSION,
                "provenance": "SIMULATED",
            }
        )

    if output_jsonl_path is not None:
        output_jsonl_path.parent.mkdir(parents=True, exist_ok=True)
        with output_jsonl_path.open("w", encoding="utf-8") as handle:
            for rec in records:
                handle.write(json.dumps(rec) + "\n")

    return records
