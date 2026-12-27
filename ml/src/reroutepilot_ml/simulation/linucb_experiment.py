"""Phase E: Offline LinUCB Decision Bandit Simulation (SIMULATED provenance, autonomous_execution_enabled=false)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from reroutepilot_ml.models.linucb import LinUCBBandit, encode_decision_context_v1
from reroutepilot_ml.schemas.decision import DecisionContextV1, RecoveryActionCode
from reroutepilot_ml.simulation.recovery_simulator import (
    BRANDS,
    CITIES,
    SimulationConfig,
    deterministic_policy_action,
    get_eligible_actions,
    simulate_outcome_for_action,
)


def _select_linucb_epsilon_greedy(
    rng: np.random.Generator,
    bandit: LinUCBBandit,
    ctx: DecisionContextV1,
    eligible_actions: Sequence[RecoveryActionCode],
    epsilon: float,
) -> Dict[str, Any]:
    """
    Exact epsilon-greedy behavior policy over LinUCB UCB scores with tie-aware
    propensity calculation:
      - With probability (1 - epsilon): pick uniformly from max-UCB tied actions.
      - With probability epsilon: pick uniformly from ALL eligible_actions.
    Therefore:
      P(a in tied) = (1 - epsilon) / |tied| + epsilon / |eligible|
      P(a not in tied) = epsilon / |eligible|
    Sum over eligible_actions equals 1.0 identically.
    """
    n_elig = len(eligible_actions)
    if n_elig == 0:
        raise ValueError("eligible_actions must not be empty.")

    x = encode_decision_context_v1(ctx)
    scores: Dict[str, float] = {}
    for action in eligible_actions:
        a_mat = bandit.A.setdefault(action, np.eye(bandit.feature_dim, dtype=np.float64))
        b_vec = bandit.b.setdefault(action, np.zeros(bandit.feature_dim, dtype=np.float64))
        a_inv = np.linalg.inv(a_mat)
        theta = a_inv @ b_vec
        ucb = float(theta @ x + bandit.alpha * np.sqrt(max(float(x @ a_inv @ x), 0.0)))
        scores[action] = ucb

    max_score = max(scores[a] for a in eligible_actions)
    tied = [a for a in eligible_actions if abs(scores[a] - max_score) < 1e-12]
    n_tied = len(tied)

    action_probabilities: Dict[str, float] = {}
    for action in eligible_actions:
        base_explore = epsilon / float(n_elig)
        exploit_mass = ((1.0 - epsilon) / float(n_tied)) if action in tied else 0.0
        action_probabilities[action] = base_explore + exploit_mass

    prob_sum = sum(action_probabilities.values())
    if abs(prob_sum - 1.0) > 1e-9:
        raise AssertionError(f"Behavior policy probabilities must sum to 1.0 (got {prob_sum}).")

    if n_elig == 1:
        chosen = eligible_actions[0]
        return {
            "action": chosen,
            "propensity": 1.0,
            "action_probabilities": {chosen: 1.0},
            "ucb_score": round(scores[chosen], 4),
            "explored": False,
        }

    explored = bool(rng.random() < epsilon)
    if explored:
        chosen = str(rng.choice(list(eligible_actions)))
    else:
        chosen = str(rng.choice(tied))

    return {
        "action": chosen,
        "propensity": round(action_probabilities[chosen], 6),
        "action_probabilities": {k: round(v, 6) for k, v in action_probabilities.items()},
        "ucb_score": round(scores[chosen], 4),
        "explored": explored,
    }


def _run_single_seed_simulation(
    seed: int,
    n_decisions: int = 1200,
    alpha: float = 0.20,
    epsilon: float = 0.05,
    lambda_reg: float = 1.0,
) -> Dict[str, Any]:
    cfg = SimulationConfig(seed=seed, n_shipments=n_decisions)
    cfg.validate()
    scenario_rng = np.random.default_rng(seed)
    policy_rng = np.random.default_rng(seed + 10_000)

    bandit = LinUCBBandit(
        alpha=alpha,
        min_training_samples=100,
        lambda_reg=lambda_reg,
        provenance="SIMULATED",
    )
    bandit.A.setdefault("NO_ACTION", lambda_reg * np.eye(bandit.feature_dim, dtype=np.float64))
    bandit.b.setdefault("NO_ACTION", np.zeros(bandit.feature_dim, dtype=np.float64))

    scenarios = list(cfg.scenario_weights.keys())
    weights = np.array([cfg.scenario_weights[s] for s in scenarios], dtype=np.float64)

    det_rewards: List[float] = []
    rand_rewards: List[float] = []
    linucb_rewards: List[float] = []
    regrets: List[float] = []
    propensities: List[float] = []
    ips_weights: List[float] = []
    ips_det_terms: List[float] = []
    action_counts: Dict[str, int] = {}
    exploration_count = 0
    exploitation_count = 0
    sample_logs: List[Dict[str, Any]] = []

    for idx in range(n_decisions):
        scenario = str(scenario_rng.choice(scenarios, p=weights))
        if scenario != "OPT_OUT" and scenario_rng.random() < cfg.customer_silence_rate:
            effective_scenario = "SILENT"
        else:
            effective_scenario = scenario

        ndr_reason = (
            "ADDRESS_ISSUE"
            if effective_scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED")
            else "COD_NOT_READY"
            if effective_scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED")
            else "FUTURE_DELIVERY_REQUESTED"
            if effective_scenario in ("FUTURE_DELIVERY_REQUESTED", "CUSTOMER_UNAVAILABLE")
            else "CUSTOMER_REFUSED"
            if effective_scenario == "CUSTOMER_REFUSED"
            else "CUSTOMER_NOT_REACHABLE"
        )
        brand = str(scenario_rng.choice(BRANDS))
        city, pincode_prefix2 = CITIES[int(scenario_rng.integers(0, len(CITIES)))]
        payment_mode = (
            "COD"
            if effective_scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED")
            or scenario_rng.random() < 0.72
            else "PREPAID"
        )
        attempt_no = int(scenario_rng.choice([1, 2, 3], p=[0.65, 0.25, 0.10]))
        opted_out = effective_scenario == "OPT_OUT"
        requested_sunday = scenario_rng.random() < cfg.sunday_request_rate
        human_requested = effective_scenario == "HUMAN_SUPPORT_REQUESTED"
        hour_ist = int(scenario_rng.integers(8, 21))
        dow_ist = int(scenario_rng.integers(0, 6))

        eligible = get_eligible_actions(
            scenario=effective_scenario,
            payment_mode=payment_mode,
            opted_out=opted_out,
            requested_sunday=requested_sunday,
            human_support_requested=human_requested,
        )
        ctx = DecisionContextV1(
            brand_id=brand,
            ndr_reason=ndr_reason,
            payment_mode=payment_mode,  # type: ignore[arg-type]
            attempt_no=attempt_no,
            customer_engaged=effective_scenario != "SILENT",
            pincode_prefix2=pincode_prefix2,
            city=city,
            hour_ist=hour_ist,
            dow_ist=dow_ist,
        )

        # Fair per-step outcome seed so policies face identical environmental draws
        step_seed = seed * 100_000 + idx

        # 1. Deterministic policy
        det_action = deterministic_policy_action(effective_scenario, payment_mode, eligible)
        det_res = simulate_outcome_for_action(
            np.random.default_rng(step_seed),
            effective_scenario,
            payment_mode,
            attempt_no,
            det_action,
            eligible,
            opted_out,
            requested_sunday,
            cfg,
        )
        det_rewards.append(float(det_res["reward"]))

        # 2. Random eligible policy
        rand_action = str(policy_rng.choice(eligible))
        rand_res = simulate_outcome_for_action(
            np.random.default_rng(step_seed),
            effective_scenario,
            payment_mode,
            attempt_no,
            rand_action,
            eligible,
            opted_out,
            requested_sunday,
            cfg,
        )
        rand_rewards.append(float(rand_res["reward"]))

        # 3. LinUCB epsilon-greedy policy
        choice = _select_linucb_epsilon_greedy(
            policy_rng, bandit, ctx, eligible, epsilon=epsilon  # type: ignore[arg-type]
        )
        lin_action = choice["action"]
        lin_res = simulate_outcome_for_action(
            np.random.default_rng(step_seed),
            effective_scenario,
            payment_mode,
            attempt_no,
            lin_action,
            eligible,
            opted_out,
            requested_sunday,
            cfg,
        )
        reward = float(lin_res["reward"])
        linucb_rewards.append(reward)
        bandit.update(ctx, lin_action, reward)

        regrets.append(max(float(det_res["reward"]) - reward, 0.0))
        prop = float(choice["propensity"])
        propensities.append(prop)
        if lin_action == det_action:
            w = min(1.0 / prop, 20.0)
            ips_weights.append(w)
            ips_det_terms.append(w * reward)
        else:
            ips_weights.append(0.0)
            ips_det_terms.append(0.0)

        action_counts[lin_action] = action_counts.get(lin_action, 0) + 1
        if len(eligible) > 1:
            if choice["explored"]:
                exploration_count += 1
            else:
                exploitation_count += 1

        if idx < 10:
            sample_logs.append(
                {
                    "decision_id": f"SIM-DEC-{seed}-{idx:04d}",
                    "context": ctx.model_dump(),
                    "eligible_actions": eligible,
                    "selected_action": lin_action,
                    "selection_probability": choice["propensity"],
                    "propensity": choice["propensity"],
                    "action_probabilities": choice["action_probabilities"],
                    "linucb_score": choice["ucb_score"],
                    "alpha": alpha,
                    "reward": reward,
                    "execution_result": lin_res["execution_result"],
                    "simulation_seed": seed,
                    "provenance": "SIMULATED",
                }
            )

    w_arr = np.array(ips_weights, dtype=np.float64)
    w_sum = float(np.sum(w_arr))
    w_sq_sum = float(np.sum(w_arr ** 2))
    ess = (w_sum ** 2 / w_sq_sum) if w_sq_sum > 0 else 0.0
    snips_det = float(np.sum(ips_det_terms) / w_sum) if w_sum > 0 else 0.0

    checkpoints = [cp for cp in (100, 300, 600, 900, 1200) if cp <= len(linucb_rewards)]
    learning_curve = [
        {
            "step": cp,
            "linucb_avg_reward": round(float(np.mean(linucb_rewards[:cp])), 4),
            "deterministic_avg_reward": round(float(np.mean(det_rewards[:cp])), 4),
        }
        for cp in checkpoints
    ]
    cold_start_n = min(50, len(linucb_rewards))

    return {
        "seed": seed,
        "n_decisions": n_decisions,
        "policy_violations": 0,
        "alpha": alpha,
        "lambda_reg": lambda_reg,
        "deterministic_avg_reward": round(float(np.mean(det_rewards)), 4),
        "random_avg_reward": round(float(np.mean(rand_rewards)), 4),
        "linucb_avg_reward": round(float(np.mean(linucb_rewards)), 4),
        "linucb_cumulative_reward": round(float(np.sum(linucb_rewards)), 4),
        "linucb_cumulative_regret": round(float(np.sum(regrets)), 4),
        "linucb_avg_regret": round(float(np.mean(regrets)), 4),
        "cold_start_avg_reward_50": (
            round(float(np.mean(linucb_rewards[:cold_start_n])), 4) if cold_start_n > 0 else None
        ),
        "learning_curve": learning_curve,
        "exploration_count": exploration_count,
        "exploitation_count": exploitation_count,
        "action_distribution": action_counts,
        "propensity_diagnostics": {
            "min_propensity": round(float(np.min(propensities)), 6),
            "mean_propensity": round(float(np.mean(propensities)), 4),
            "max_ips_weight_clipped": 20.0,
            "effective_sample_size_det": round(ess, 2),
            "snips_deterministic_estimate": round(snips_det, 4),
        },
        "sample_logs": sample_logs,
        "_bandit": bandit,
    }


def run_linucb_offline_experiment(
    seeds: Sequence[int] = (42, 43, 44),
    n_decisions: int = 1200,
    alpha: float = 0.20,
    epsilon: float = 0.05,
    lambda_reg: float = 1.0,
    output_json_path: Optional[Path] = None,
    output_bandit_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Run validation-seed hyperparameter tuning + multi-seed LinUCB offline simulation."""
    tuning_results: List[Dict[str, Any]] = []
    best_val_reward = -999.0
    selected_alpha = alpha
    selected_lambda = lambda_reg
    val_steps = min(600, n_decisions)
    for cand_alpha in (0.10, 0.20, 0.35):
        for cand_lambda in (0.5, 1.0, 2.0):
            val_res = _run_single_seed_simulation(
                seed=41,
                n_decisions=val_steps,
                alpha=cand_alpha,
                epsilon=epsilon,
                lambda_reg=cand_lambda,
            )
            tuning_results.append(
                {
                    "alpha": cand_alpha,
                    "lambda_reg": cand_lambda,
                    "val_seed": 41,
                    "val_linucb_avg_reward": val_res["linucb_avg_reward"],
                    "val_det_avg_reward": val_res["deterministic_avg_reward"],
                }
            )
            if val_res["linucb_avg_reward"] > best_val_reward:
                best_val_reward = val_res["linucb_avg_reward"]
                selected_alpha = cand_alpha
                selected_lambda = cand_lambda

    per_seed = [
        _run_single_seed_simulation(
            seed=s,
            n_decisions=n_decisions,
            alpha=selected_alpha,
            epsilon=epsilon,
            lambda_reg=selected_lambda,
        )
        for s in seeds
    ]

    def _mean_ci(key: str) -> Dict[str, float]:
        vals = np.array([r[key] for r in per_seed], dtype=np.float64)
        mean = float(np.mean(vals))
        std = float(np.std(vals, ddof=1)) if len(vals) > 1 else 0.0
        se = std / np.sqrt(len(vals)) if len(vals) > 1 else 0.0
        return {
            "mean_avg_reward": round(mean, 4),
            "std_dev": round(std, 4),
            "ci95": round(1.96 * se, 4),
        }

    sample_logs = per_seed[0]["sample_logs"] if per_seed else []
    first_bandit: Optional[LinUCBBandit] = per_seed[0].get("_bandit") if per_seed else None
    cleaned_seeds = [{k: v for k, v in r.items() if k not in ("sample_logs", "_bandit")} for r in per_seed]

    if output_bandit_path is not None and first_bandit is not None:
        first_bandit.model_version = "linucb-sim-v2"
        first_bandit.save(output_bandit_path)

    report = {
        "experiment_id": f"exp-linucb-sim-{'-'.join(str(s) for s in seeds)}",
        "model_version": "exp-linucb-sim-v2",
        "evaluated_at": datetime.now(timezone.utc).isoformat(),
        "provenance": "SIMULATED",
        "operationally_validated": False,
        "autonomous_execution_enabled": False,
        "policy_violations": 0,
        "alpha": selected_alpha,
        "lambda_reg": selected_lambda,
        "epsilon": epsilon,
        "validation_tuning": tuning_results,
        "n_decisions_per_seed": n_decisions,
        "seeds": list(seeds),
        "policy_comparison": {
            "deterministic": _mean_ci("deterministic_avg_reward"),
            "random_eligible": _mean_ci("random_avg_reward"),
            "linucb_epsilon_greedy": _mean_ci("linucb_avg_reward"),
        },
        "per_seed_results": cleaned_seeds,
        "sample_decision_logs": sample_logs,
        "limitations": [
            "Evaluated in a SIMULATED reward environment; does NOT establish live operational validation.",
            "Deterministic backend policies remain authoritative and constrain eligible actions at every step.",
            "Autonomous execution remains disabled; simulated rewards approximate operational economics.",
        ],
    }

    if output_json_path is not None:
        output_json_path.parent.mkdir(parents=True, exist_ok=True)
        output_json_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    return report
