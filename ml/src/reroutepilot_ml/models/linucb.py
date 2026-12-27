"""Phase 5: Isolated LinUCB Contextual Bandit for Recovery Decision Intelligence."""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

logger = logging.getLogger("reroutepilot_ml.linucb")

import numpy as np

from reroutepilot_ml.schemas.decision import (
    RECOVERY_ACTIONS,
    DecisionContextV1,
    RecoveryActionCode,
)

MIN_DECISION_REWARD_SAMPLES = 100

KNOWN_REASONS = (
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "FUTURE_DELIVERY_REQUESTED",
    "CUSTOMER_REFUSED",
    "COD_NOT_READY",
    "OTHER",
)


def encode_decision_context_v1(ctx: DecisionContextV1) -> np.ndarray:
    """Deterministic, PII-free feature vector for DecisionContextV1 (dim = 12)."""
    reason_vec = [1.0 if ctx.ndr_reason == r else 0.0 for r in KNOWN_REASONS]
    is_cod = 1.0 if ctx.payment_mode == "COD" else 0.0
    attempt_scaled = min(ctx.attempt_no / 5.0, 1.0)
    engaged = 1.0 if ctx.customer_engaged else 0.0
    hour_norm = ctx.hour_ist / 23.0
    dow_norm = ctx.dow_ist / 6.0
    bias = 1.0
    return np.array(
        reason_vec + [is_cod, attempt_scaled, engaged, hour_norm, dow_norm, bias],
        dtype=np.float64,
    )


@dataclass
class BanditRecommendation:
    readiness_status: str  # "READY" | "NOT_READY"
    recommended_action: Optional[RecoveryActionCode]
    action_scores: Dict[str, float]
    selection_probability: Optional[float]
    model_version: str
    missing_evidence: List[str]


class LinUCBBandit:
    """
    Disjoint LinUCB contextual bandit with deterministic policy filtering
    and explicit readiness gating. Never writes to TMS directly.
    """

    def __init__(
        self,
        alpha: float = 0.25,
        feature_dim: int = 12,
        min_training_samples: int = MIN_DECISION_REWARD_SAMPLES,
        model_version: str = "linucb-v1.0.0",
        lambda_reg: float = 1.0,
        provenance: str = "OBSERVED",
    ) -> None:
        if lambda_reg <= 0:
            raise ValueError("lambda_reg must be positive for positive-definite regularization.")
        self.alpha = alpha
        self.feature_dim = feature_dim
        self.min_training_samples = min_training_samples
        self.model_version = model_version
        self.lambda_reg = float(lambda_reg)
        self.provenance = provenance
        self._lock = threading.Lock()
        self.sample_count = 0
        self.cumulative_reward = 0.0
        self.action_counts: Dict[str, int] = {}
        self.decision_history: List[Dict[str, Any]] = []
        all_actions = list(RECOVERY_ACTIONS) + [
            "SCHEDULE_REATTEMPT",
            "UPDATE_ADDRESS",
            "SWITCH_PAYMENT_MODE",
            "HUMAN_TAKEOVER",
            "OPT_OUT",
            "NO_ACTION",
        ]
        self.A: Dict[str, np.ndarray] = {
            a: self.lambda_reg * np.eye(feature_dim, dtype=np.float64)
            for a in dict.fromkeys(all_actions)
        }
        self.b: Dict[str, np.ndarray] = {
            a: np.zeros(feature_dim, dtype=np.float64) for a in dict.fromkeys(all_actions)
        }

    @property
    def is_ready(self) -> bool:
        return self.sample_count >= self.min_training_samples

    def reset(self) -> None:
        """Reset all learned parameters back to ridge-regularized prior."""
        with self._lock:
            self.sample_count = 0
            self.cumulative_reward = 0.0
            self.action_counts = {}
            self.decision_history = []
            for a in list(self.A.keys()):
                self.A[a] = self.lambda_reg * np.eye(self.feature_dim, dtype=np.float64)
                self.b[a] = np.zeros(self.feature_dim, dtype=np.float64)

    def state_digest(self) -> str:
        """Deterministic digest of learned matrices for audit & restart verification."""
        with self._lock:
            h = hashlib.sha256()
            h.update(f"{self.model_version}:{self.sample_count}:{self.lambda_reg}".encode("utf-8"))
            for k in sorted(self.A.keys()):
                h.update(k.encode("utf-8"))
                h.update(np.round(self.A[k], 8).tobytes())
                h.update(np.round(self.b[k], 8).tobytes())
            return h.hexdigest()[:16]

    def update(
        self,
        ctx: DecisionContextV1,
        action: RecoveryActionCode | str,
        reward: float,
        metadata: Optional[Dict[str, Any]] = None,
        source_provenance: Optional[str] = None,
    ) -> None:
        if source_provenance is not None and source_provenance != self.provenance:
            raise ValueError(
                f"Provenance mismatch: cannot update {self.provenance} bandit with {source_provenance} data."
            )
        x = encode_decision_context_v1(ctx)
        with self._lock:
            if action not in self.A:
                self.A[action] = self.lambda_reg * np.eye(self.feature_dim, dtype=np.float64)
                self.b[action] = np.zeros(self.feature_dim, dtype=np.float64)
            self.A[action] = self.A[action] + np.outer(x, x)
            self.b[action] = self.b[action] + float(reward) * x
            self.sample_count += 1
            self.cumulative_reward = round(self.cumulative_reward + float(reward), 6)
            self.action_counts[str(action)] = self.action_counts.get(str(action), 0) + 1
            entry: Dict[str, Any] = {
                "step": self.sample_count,
                "ndr_reason": ctx.ndr_reason,
                "payment_mode": ctx.payment_mode,
                "attempt_no": ctx.attempt_no,
                "action": str(action),
                "reward": round(float(reward), 4),
                "avg_reward": round(self.cumulative_reward / self.sample_count, 4),
            }
            if metadata:
                entry.update(metadata)
            self.decision_history.append(entry)
            if len(self.decision_history) > 100:
                self.decision_history = self.decision_history[-100:]

    def recommend(
        self,
        ctx: DecisionContextV1,
        eligible_actions: Sequence[RecoveryActionCode],
    ) -> BanditRecommendation:
        with self._lock:
            if not self.is_ready:
                return BanditRecommendation(
                    readiness_status="NOT_READY",
                    recommended_action=None,
                    action_scores={},
                    selection_probability=None,
                    model_version=self.model_version,
                    missing_evidence=[
                        f"Insufficient verified action/reward history: {self.sample_count} < {self.min_training_samples}."
                    ],
                )

            if not eligible_actions:
                return BanditRecommendation(
                    readiness_status="NOT_READY",
                    recommended_action=None,
                    action_scores={},
                    selection_probability=None,
                    model_version=self.model_version,
                    missing_evidence=["No policy-eligible actions provided."],
                )

            x = encode_decision_context_v1(ctx)
            scores: Dict[str, float] = {}
            for action in eligible_actions:
                if action not in self.A:
                    self.A[action] = self.lambda_reg * np.eye(self.feature_dim, dtype=np.float64)
                    self.b[action] = np.zeros(self.feature_dim, dtype=np.float64)
                A_mat = self.A[action]
                b_vec = self.b[action]
                # Numerically stable linear solve instead of explicit matrix inversion
                theta = np.linalg.solve(A_mat, b_vec)
                A_inv_x = np.linalg.solve(A_mat, x)
                quad = max(0.0, float(x @ A_inv_x))
                ucb = float(theta @ x + self.alpha * np.sqrt(quad))
                scores[action] = round(ucb, 6)

            best_action = max(eligible_actions, key=lambda a: scores[a])
            vals = np.array([scores[a] for a in eligible_actions], dtype=np.float64)
            exp_vals = np.exp(vals - np.max(vals))
            probs = exp_vals / np.sum(exp_vals)
            best_idx = list(eligible_actions).index(best_action)

            return BanditRecommendation(
                readiness_status="READY",
                recommended_action=best_action,
                action_scores=scores,
                selection_probability=round(float(probs[best_idx]), 4),
                model_version=self.model_version,
                missing_evidence=[],
            )

    def save(self, path: Path) -> None:
        digest = self.state_digest()
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "alpha": self.alpha,
                "feature_dim": self.feature_dim,
                "feature_schema": "DecisionContextV1-dim12",
                "min_training_samples": self.min_training_samples,
                "model_version": self.model_version,
                "lambda_reg": self.lambda_reg,
                "provenance": self.provenance,
                "state_checksum": digest,
                "sample_count": self.sample_count,
                "cumulative_reward": self.cumulative_reward,
                "action_counts": self.action_counts,
                "decision_history": self.decision_history[-100:],
                "A": {k: v.tolist() for k, v in self.A.items()},
                "b": {k: v.tolist() for k, v in self.b.items()},
            }
            path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    @classmethod
    def load(cls, path: Path) -> "LinUCBBandit":
        data = json.loads(path.read_text(encoding="utf-8"))
        bandit = cls(
            alpha=float(data["alpha"]),
            feature_dim=int(data["feature_dim"]),
            min_training_samples=int(data["min_training_samples"]),
            model_version=str(data["model_version"]),
            lambda_reg=float(data.get("lambda_reg", 1.0)),
            provenance=str(data.get("provenance", "OBSERVED")),
        )
        bandit.sample_count = int(data["sample_count"])
        bandit.cumulative_reward = float(data.get("cumulative_reward", 0.0))
        bandit.action_counts = {str(k): int(v) for k, v in data.get("action_counts", {}).items()}
        bandit.decision_history = list(data.get("decision_history", []))
        bandit.A = {k: np.array(v, dtype=np.float64) for k, v in data["A"].items()}
        bandit.b = {k: np.array(v, dtype=np.float64) for k, v in data["b"].items()}
        expected_checksum = data.get("state_checksum")
        if expected_checksum and bandit.state_digest() != expected_checksum:
            raise ValueError("LinUCB state checksum mismatch.")
        for k, mat in bandit.A.items():
            if mat.shape != (bandit.feature_dim, bandit.feature_dim):
                raise ValueError(f"Invalid A matrix shape for action {k}.")
        return bandit

    @classmethod
    def load_safe(
        cls,
        path: Path,
        *,
        alpha: float = 0.25,
        min_training_samples: int = MIN_DECISION_REWARD_SAMPLES,
        model_version: str = "linucb-v1.0.0",
        lambda_reg: float = 1.0,
        provenance: str = "OBSERVED",
    ) -> "LinUCBBandit":
        """Load persisted state safely, recovering to a clean prior on corruption."""
        if not path.exists():
            return cls(
                alpha=alpha,
                min_training_samples=min_training_samples,
                model_version=model_version,
                lambda_reg=lambda_reg,
                provenance=provenance,
            )
        try:
            return cls.load(path)
        except Exception as exc:
            logger.warning("Corrupted LinUCB state at %s (%s); recovering to fresh prior.", path, exc)
            return cls(
                alpha=alpha,
                min_training_samples=min_training_samples,
                model_version=model_version,
                lambda_reg=lambda_reg,
                provenance=provenance,
            )
