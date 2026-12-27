"""Phase 5: Defensible Offline Policy Evaluation (OPE) for LinUCB."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

from reroutepilot_ml.models.linucb import MIN_DECISION_REWARD_SAMPLES, LinUCBBandit
from reroutepilot_ml.schemas.decision import DecisionContextV1, RecoveryActionCode


@dataclass
class OfflineDecisionRecord:
    context: DecisionContextV1
    eligible_actions: List[RecoveryActionCode]
    executed_action: RecoveryActionCode
    verified_reward: float
    decided_at_iso: str
    selection_probability: Optional[float] = None
    provenance: str = "OBSERVED"


def evaluate_linucb_offline(
    records: Sequence[OfflineDecisionRecord],
    alpha: float = 0.25,
    min_samples: int = MIN_DECISION_REWARD_SAMPLES,
    min_propensity: float = 0.05,
) -> Dict[str, Any]:
    eligible_records = [
        r for r in records if r.provenance == "OBSERVED" and r.executed_action in r.eligible_actions
    ]
    n = len(eligible_records)
    if n < min_samples:
        return {
            "ope_status": "INSUFFICIENT_DATA",
            "eligible_count": n,
            "min_required": min_samples,
            "action_coverage": len({r.executed_action for r in eligible_records}),
            "propensity_coverage_rate": (
                round(sum(1 for r in eligible_records if r.selection_probability is not None) / n, 4)
                if n > 0
                else 0.0
            ),
            "ips_valid": False,
            "limitations": [
                f"Only {n} eligible OBSERVED executed-decision/verified-reward pairs (< {min_samples}).",
                "Offline policy evaluation cannot support promotion; bandit remains in shadow mode.",
            ],
        }

    ordered = sorted(eligible_records, key=lambda r: r.decided_at_iso)
    split_idx = int(len(ordered) * 0.7)
    train_recs = ordered[:split_idx]
    eval_recs = ordered[split_idx:]

    bandit = LinUCBBandit(alpha=alpha, min_training_samples=1)
    for r in train_recs:
        bandit.update(r.context, r.executed_action, r.verified_reward)

    hist_rewards = [r.verified_reward for r in eval_recs]
    replay_rewards: List[float] = []
    ips_terms: List[float] = []
    propensities_complete = all(
        r.selection_probability is not None and r.selection_probability > 0 for r in eval_recs
    )

    for r in eval_recs:
        rec = bandit.recommend(r.context, r.eligible_actions)
        if rec.recommended_action == r.executed_action:
            replay_rewards.append(r.verified_reward)
            if propensities_complete and r.selection_probability is not None:
                p = max(float(r.selection_probability), min_propensity)
                ips_terms.append(r.verified_reward / p)
        elif propensities_complete:
            ips_terms.append(0.0)

    return {
        "ope_status": "EVALUATED",
        "eligible_count": n,
        "train_count": len(train_recs),
        "eval_count": len(eval_recs),
        "action_coverage": len({r.executed_action for r in eligible_records}),
        "historical_avg_reward": round(sum(hist_rewards) / len(hist_rewards), 4),
        "replay_match_count": len(replay_rewards),
        "replay_avg_reward": (
            round(sum(replay_rewards) / len(replay_rewards), 4) if replay_rewards else None
        ),
        "ips_valid": propensities_complete,
        "ips_estimated_reward": (
            round(sum(ips_terms) / len(eval_recs), 4) if propensities_complete else None
        ),
        "limitations": (
            []
            if propensities_complete
            else ["Propensity scores missing for some historical logs; IPS disabled."]
        ),
    }
