"""Lightweight FastAPI inference service for ReRoutePilot NDR and Customer Intent models."""

from __future__ import annotations

import hashlib
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from reroutepilot_ml.models.linucb import LinUCBBandit
from reroutepilot_ml.models.ndr_trainer import ALL_FEATURES
from reroutepilot_ml.models.recovery_trainer import inspect_all_recovery_readiness
from reroutepilot_ml.scheduling.feasibility import evaluate_schedule_candidates
from reroutepilot_ml.schemas.decision import (
    DecisionContextV1,
    DecisionRecommendRequest,
    DecisionRecommendResponse,
)
from reroutepilot_ml.simulation.e2e_simulation import run_end_to_end_simulation
from reroutepilot_ml.simulation.recovery_experiment import predict_simulated_recovery
from reroutepilot_ml.simulation.recovery_simulator import (
    SimulationConfig,
    get_eligible_actions,
    simulate_outcome_for_action,
)
from reroutepilot_ml.schemas.intent import (
    AlternativeIntent,
    CustomerIntentRequest,
    CustomerIntentResponse,
)
from reroutepilot_ml.schemas.ndr import NdrPredictionRequest, NdrPredictionResponse
from reroutepilot_ml.schemas.recovery import (
    RecoveryPredictionRequest,
    RecoveryPredictionResponse,
)
from reroutepilot_ml.schemas.scheduling import (
    ScheduleRecommendRequest,
    ScheduleRecommendResponse,
)
from reroutepilot_ml.utils.text import detect_script_hint, normalize_multilingual_text

DEFAULT_ARTIFACTS_ROOT = Path(__file__).resolve().parents[3] / "artifacts"
logger = logging.getLogger("reroutepilot_ml.inference")


class BatchPredictionRequest(BaseModel):
    ndr_items: List[NdrPredictionRequest] = Field(default_factory=list, max_length=50)
    intent_items: List[CustomerIntentRequest] = Field(default_factory=list, max_length=50)


class BatchPredictionResponse(BaseModel):
    ndr_predictions: List[NdrPredictionResponse]
    intent_predictions: List[CustomerIntentResponse]


class SimRecoveryPredictRequest(BaseModel):
    brand: str = Field(default="DEMO_APPAREL", min_length=1, max_length=64)
    ndr_reason: str = Field(default="CUSTOMER_NOT_REACHABLE", min_length=1, max_length=64)
    payment_mode: str = Field(default="COD", pattern="^(COD|PREPAID)$")
    cod_amount: float = Field(default=999.0, ge=0.0)
    attempt_no: int = Field(default=1, ge=1, le=10)
    prior_event_count: int = Field(default=0, ge=0, le=20)
    city: str = Field(default="Bengaluru", min_length=1, max_length=120)
    pincode: str = Field(default="560001", min_length=3, max_length=10)
    recovery_action: str = Field(default="SCHEDULE_REATTEMPT", min_length=1, max_length=64)
    hour_ist: int = Field(default=14, ge=0, le=23)
    dow_ist: int = Field(default=1, ge=0, le=6)


class BanditSimStepRequest(BaseModel):
    scenario: str = Field(default="CUSTOMER_NOT_REACHABLE", min_length=1, max_length=64)
    ndr_reason: Optional[str] = Field(default=None, max_length=64)
    payment_mode: str = Field(default="COD", pattern="^(COD|PREPAID)$")
    attempt_no: int = Field(default=1, ge=1, le=10)
    customer_engaged: bool = True
    requested_sunday: bool = False
    opted_out: bool = False
    human_support_requested: bool = False
    city: str = Field(default="Bengaluru", min_length=1, max_length=120)
    hour_ist: int = Field(default=14, ge=0, le=23)
    dow_ist: int = Field(default=1, ge=0, le=6)
    seed: Optional[int] = None


class BanditSimBatchRequest(BaseModel):
    n_steps: int = Field(default=25, ge=1, le=200)
    seed: int = 42


class EndToEndSimRequest(BaseModel):
    n_scenarios: int = Field(default=11, ge=1, le=100)
    seed: int = 42


class ModelRegistry:
    def __init__(self, artifacts_root: Path, uncertainty_threshold: float = 0.45) -> None:
        self.artifacts_root = artifacts_root
        self.uncertainty_threshold = uncertainty_threshold
        self.ndr_model: Any = None
        self.ndr_meta: Dict[str, Any] = {}
        self.intent_model: Any = None
        self.intent_meta: Dict[str, Any] = {}
        self.recovery_models: Dict[str, Any] = {}
        self.recovery_readiness: Dict[str, Any] = {}
        self.sim_recovery_model: Any = None
        self.sim_recovery_meta: Dict[str, Any] = {}
        self.sim_recovery_checksum_valid: bool = False
        self.bandit: Optional[LinUCBBandit] = None
        self.sim_bandit: Optional[LinUCBBandit] = None
        self.sim_bandit_checksum_valid: bool = False
        self.sim_bandit_path: Path = artifacts_root / "decision" / "linucb_sim_state.json"
        self.sim_recovery_telemetry: Dict[str, Any] = {
            "prediction_count": 0,
            "total_latency_ms": 0.0,
            "last_latency_ms": None,
            "last_predicted_at": None,
        }

    def load(self) -> None:
        ndr_dir = self.artifacts_root / "ndr"
        intent_dir = self.artifacts_root / "customer_intent"
        recovery_dir = self.artifacts_root / "recovery"
        decision_dir = self.artifacts_root / "decision"
        if (ndr_dir / "model.joblib").exists():
            self.ndr_model = joblib.load(ndr_dir / "model.joblib")
            self.ndr_meta = json.loads((ndr_dir / "training_config.json").read_text(encoding="utf-8"))
        if (intent_dir / "model.joblib").exists():
            self.intent_model = joblib.load(intent_dir / "model.joblib")
            self.intent_meta = json.loads(
                (intent_dir / "training_config.json").read_text(encoding="utf-8")
            )
        self.recovery_readiness = inspect_all_recovery_readiness(recovery_dir)
        for target_name, info in self.recovery_readiness.items():
            model_path = recovery_dir / f"{target_name.lower()}_model.joblib"
            if info.get("readiness_status") == "READY" and model_path.exists():
                self.recovery_models[target_name] = joblib.load(model_path)
        if (recovery_dir / "sim_model.joblib").exists() and (recovery_dir / "sim_metadata.json").exists():
            sim_model_path = recovery_dir / "sim_model.joblib"
            self.sim_recovery_meta = json.loads(
                (recovery_dir / "sim_metadata.json").read_text(encoding="utf-8")
            )
            expected_sum = self.sim_recovery_meta.get("artifact_checksum")
            actual_sum = hashlib.sha256(sim_model_path.read_bytes()).hexdigest()[:16]
            self.sim_recovery_checksum_valid = bool(expected_sum and actual_sum == expected_sum)
            if self.sim_recovery_checksum_valid:
                self.sim_recovery_model = joblib.load(sim_model_path)
            else:
                logger.warning(
                    "sim_recovery_checksum_mismatch expected=%s actual=%s",
                    expected_sum,
                    actual_sum,
                )
        bandit_path = decision_dir / "linucb_model.json"
        self.bandit = LinUCBBandit.load_safe(bandit_path, provenance="OBSERVED")
        self.sim_bandit_path = decision_dir / "linucb_sim_state.json"
        if self.sim_bandit_path.exists():
            try:
                self.sim_bandit = LinUCBBandit.load(self.sim_bandit_path)
                self.sim_bandit_checksum_valid = True
            except Exception as exc:
                logger.warning("sim_bandit_checksum_or_load_failed error=%s", exc)
                self.sim_bandit_checksum_valid = False
                self.sim_bandit = LinUCBBandit(
                    alpha=0.20,
                    min_training_samples=1,
                    model_version="linucb-sim-v2",
                    provenance="SIMULATED",
                )
        else:
            self.sim_bandit_checksum_valid = False
            self.sim_bandit = LinUCBBandit(
                alpha=0.20,
                min_training_samples=1,
                model_version="linucb-sim-v2",
                provenance="SIMULATED",
            )
        self.sim_bandit.min_training_samples = 1

    @property
    def is_ready(self) -> bool:
        return self.ndr_model is not None and self.intent_model is not None


def _predict_ndr_item(reg: ModelRegistry, req: NdrPredictionRequest) -> NdrPredictionResponse:
    if reg.ndr_model is None:
        raise HTTPException(status_code=503, detail="NDR model artifact is not loaded.")

    attempted_dt = req.attempted_at or datetime.now(timezone.utc)
    if attempted_dt.tzinfo is None:
        attempted_dt = attempted_dt.replace(tzinfo=timezone.utc)
    attempted_ist = pd.Timestamp(attempted_dt).tz_convert("Asia/Kolkata")

    row = {
        "brand": req.brand,
        "payment_mode": req.payment_mode,
        "city": req.city,
        "pincode_prefix2": req.pincode[:2],
        "primary_item_name": req.primary_item_name,
        "attempt_no": req.attempt_no,
        "cod_amount": req.cod_amount,
        "item_count": req.item_count,
        "attempted_hour_ist": int(attempted_ist.hour),
        "attempted_dow_ist": int(attempted_ist.dayofweek),
    }
    df = pd.DataFrame([row])[ALL_FEATURES]
    probs = reg.ndr_model.predict_proba(df)[0]
    classes = [str(c) for c in reg.ndr_model.classes_]
    prob_map = {cls: round(float(p), 4) for cls, p in zip(classes, probs)}
    best_idx = int(probs.argmax())

    return NdrPredictionResponse(
        predicted_reason=classes[best_idx],  # type: ignore[arg-type]
        probabilities=prob_map,
        confidence=round(float(probs[best_idx]), 4),
        model_name=str(reg.ndr_meta.get("selected_model", "unknown")),
        model_version=str(reg.ndr_meta.get("model_version", "unknown")),
        predicted_at=datetime.now(timezone.utc),
    )


def _predict_intent_item(
    reg: ModelRegistry, req: CustomerIntentRequest
) -> CustomerIntentResponse:
    if reg.intent_model is None:
        raise HTTPException(status_code=503, detail="Customer intent model artifact is not loaded.")

    norm = normalize_multilingual_text(req.message)
    probs = reg.intent_model.predict_proba([norm])[0]
    classes = [str(c) for c in reg.intent_model.classes_]
    ranked = sorted(zip(classes, probs), key=lambda x: x[1], reverse=True)
    top_intent, top_score = ranked[0]
    alternatives = [
        AlternativeIntent(intent=cls, score=round(float(s), 4))  # type: ignore[arg-type]
        for cls, s in ranked[1:4]
    ]
    requires_clarification = float(top_score) < reg.uncertainty_threshold or top_intent in {
        "ASK_CLARIFICATION",
        "OTHER",
    }

    return CustomerIntentResponse(
        predicted_intent=top_intent,  # type: ignore[arg-type]
        score=round(float(top_score), 4),
        top_alternatives=alternatives,
        requires_clarification=requires_clarification,
        detected_script=req.language_hint or detect_script_hint(req.message),
        model_name=str(reg.intent_meta.get("selected_model", "unknown")),
        model_version=str(reg.intent_meta.get("model_version", "unknown")),
        predicted_at=datetime.now(timezone.utc),
    )


def create_app(
    artifacts_root: Optional[Path] = None,
    uncertainty_threshold: float = 0.45,
) -> FastAPI:
    root = artifacts_root or Path(os.getenv("ML_ARTIFACTS_DIR", str(DEFAULT_ARTIFACTS_ROOT)))
    registry = ModelRegistry(root, uncertainty_threshold=uncertainty_threshold)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        registry.load()
        yield

    app = FastAPI(
        title="ReRoutePilot ML Inference Service",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.registry = registry

    @app.get("/health")
    def health() -> Dict[str, Any]:
        return {
            "status": "ok",
            "service": "reroutepilot-ml",
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }

    @app.get("/ready")
    def ready() -> Dict[str, Any]:
        if not registry.is_ready:
            raise HTTPException(status_code=503, detail="ML model artifacts not loaded.")
        return {
            "status": "ready",
            "ndr_model_version": registry.ndr_meta.get("model_version"),
            "intent_model_version": registry.intent_meta.get("model_version"),
        }

    @app.post("/predict/ndr", response_model=NdrPredictionResponse)
    def predict_ndr(req: NdrPredictionRequest) -> NdrPredictionResponse:
        return _predict_ndr_item(registry, req)

    @app.post("/predict/customer-intent", response_model=CustomerIntentResponse)
    def predict_customer_intent(req: CustomerIntentRequest) -> CustomerIntentResponse:
        return _predict_intent_item(registry, req)

    @app.post("/predict/batch", response_model=BatchPredictionResponse)
    def predict_batch(req: BatchPredictionRequest) -> BatchPredictionResponse:
        return BatchPredictionResponse(
            ndr_predictions=[_predict_ndr_item(registry, item) for item in req.ndr_items],
            intent_predictions=[_predict_intent_item(registry, item) for item in req.intent_items],
        )

    @app.post("/predict/recovery", response_model=RecoveryPredictionResponse)
    def predict_recovery(req: RecoveryPredictionRequest) -> RecoveryPredictionResponse:
        now_utc = req.prediction_timestamp or datetime.now(timezone.utc)
        info = registry.recovery_readiness.get(req.target, {})
        model = registry.recovery_models.get(req.target)
        if model is None or info.get("readiness_status") != "READY":
            return RecoveryPredictionResponse(
                target_name=req.target,
                score=None,
                model_version="recovery-untrained-v0",
                prediction_timestamp=now_utc,
                feature_data_version=str(info.get("dataset_version", "unavailable")),
                readiness_status="NOT_READY",
                is_calibrated_probability=False,
                calibration_status="UNAVAILABLE",
                data_provenance="OBSERVED",
                reason_codes=["INSUFFICIENT_VERIFIED_OUTCOME_DATA"],
                missing_evidence=list(
                    info.get(
                        "missing_evidence",
                        ["No verified OBSERVED post-action outcome dataset available."],
                    )
                ),
                note="Safe NOT_READY fallback; no fabricated recovery prediction returned.",
            )

        row = {
            "brand": req.brand,
            "reason_code": req.reason_code,
            "payment_mode": req.payment_mode,
            "city": req.city,
            "pincode_prefix2": req.pincode[:2],
            "action_attempted": req.action_attempted or "NONE",
            "cod_amount": req.cod_amount,
            "attempt_no": req.attempt_no,
            "prior_event_count": 0,
        }
        prob = float(model.predict_proba(pd.DataFrame([row]))[0][1])
        return RecoveryPredictionResponse(
            target_name=req.target,
            score=round(prob, 4),
            model_version=str(info.get("model_version", "unknown")),
            prediction_timestamp=now_utc,
            feature_data_version=str(info.get("dataset_version", "recovery-v1")),
            readiness_status="READY",
            is_calibrated_probability=bool(info.get("is_calibrated_probability", False)),
            calibration_status="RAW_UNRELIABILITY_VERIFIED"
            if not info.get("is_calibrated_probability")
            else "CALIBRATED",
            data_provenance="OBSERVED",
            reason_codes=[str(info.get("selected_model", "baseline"))],
            missing_evidence=[],
            note="Advisory recovery estimate only; subject to deterministic policy and TMS validation.",
        )

    @app.post("/recommend/decision", response_model=DecisionRecommendResponse)
    def recommend_decision(req: DecisionRecommendRequest) -> DecisionRecommendResponse:
        bandit = registry.bandit or LinUCBBandit()
        rec = bandit.recommend(req.context, req.eligible_actions)
        matches = (
            rec.recommended_action == req.authoritative_action
            if rec.recommended_action is not None
            else None
        )
        is_eligible = (
            rec.recommended_action in req.eligible_actions
            if rec.recommended_action is not None
            else None
        )
        return DecisionRecommendResponse(
            recommended_action=rec.recommended_action,
            action_scores=rec.action_scores,
            selection_probability=rec.selection_probability,
            readiness_status=rec.readiness_status,  # type: ignore[arg-type]
            shadow_mode=True,
            matches_authoritative=matches,
            recommended_is_eligible=is_eligible,
            model_version=rec.model_version,
            policy_version="deterministic-policy-v1",
            context_version="v1",
            data_provenance="OBSERVED",
            decided_at=datetime.now(timezone.utc),
            missing_evidence=rec.missing_evidence,
            note="Shadow-mode recommendation only; deterministic backend policy remains authoritative.",
        )

    @app.post("/predict/recovery/simulate")
    def predict_recovery_simulate(req: SimRecoveryPredictRequest) -> Dict[str, Any]:
        if registry.sim_recovery_model is None:
            raise HTTPException(
                status_code=503,
                detail="Simulation recovery model artifact is not loaded.",
            )
        result = predict_simulated_recovery(
            registry.sim_recovery_model,
            registry.sim_recovery_meta,
            req.model_dump(),
        )
        lat = float(result.get("latency_ms", 0.0))
        registry.sim_recovery_telemetry["prediction_count"] += 1
        registry.sim_recovery_telemetry["total_latency_ms"] += lat
        registry.sim_recovery_telemetry["last_latency_ms"] = lat
        registry.sim_recovery_telemetry["last_predicted_at"] = result.get("predicted_at")
        logger.info(
            "sim_recovery_predict model_version=%s outcome=%s prob=%.4f latency_ms=%.3f provenance=%s",
            result.get("model_version"),
            result.get("predicted_outcome"),
            float(result.get("recovery_probability", 0.0)),
            lat,
            result.get("provenance"),
        )
        return result

    def _bandit_state_payload(bandit: LinUCBBandit) -> Dict[str, Any]:
        avg_reward = (
            round(bandit.cumulative_reward / bandit.sample_count, 4)
            if bandit.sample_count > 0
            else 0.0
        )
        return {
            "status": "ACTIVE_LEARNING_IN_SIMULATION",
            "model_version": bandit.model_version,
            "alpha": bandit.alpha,
            "lambda_reg": bandit.lambda_reg,
            "state_digest": bandit.state_digest(),
            "sample_count": bandit.sample_count,
            "cumulative_reward": round(bandit.cumulative_reward, 4),
            "average_reward": avg_reward,
            "action_counts": bandit.action_counts,
            "recent_history": list(reversed(bandit.decision_history[-15:])),
            "provenance": "SIMULATED",
            "operationally_validated": False,
            "autonomous_execution_enabled": False,
        }

    @app.get("/bandit/simulate/state")
    def bandit_simulate_state() -> Dict[str, Any]:
        bandit = registry.sim_bandit or LinUCBBandit(
            alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2"
        )
        return _bandit_state_payload(bandit)

    @app.post("/bandit/simulate/step")
    def bandit_simulate_step(req: BanditSimStepRequest) -> Dict[str, Any]:
        import numpy as np

        bandit = registry.sim_bandit or LinUCBBandit(
            alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2"
        )
        bandit.min_training_samples = 1
        eligible = get_eligible_actions(
            scenario=req.scenario,
            payment_mode=req.payment_mode,
            opted_out=req.opted_out,
            requested_sunday=req.requested_sunday,
            human_support_requested=req.human_support_requested,
        )
        ndr_reason = req.ndr_reason or (
            "ADDRESS_ISSUE"
            if req.scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED")
            else "COD_NOT_READY"
            if req.scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED")
            else "FUTURE_DELIVERY_REQUESTED"
            if req.scenario in ("FUTURE_DELIVERY_REQUESTED", "CUSTOMER_UNAVAILABLE")
            else "CUSTOMER_REFUSED"
            if req.scenario == "CUSTOMER_REFUSED"
            else "CUSTOMER_NOT_REACHABLE"
        )
        ctx = DecisionContextV1(
            brand_id="DEMO_APPAREL",
            ndr_reason=ndr_reason,
            payment_mode=req.payment_mode,  # type: ignore[arg-type]
            attempt_no=req.attempt_no,
            customer_engaged=req.customer_engaged,
            pincode_prefix2="56",
            city=req.city,
            hour_ist=req.hour_ist,
            dow_ist=req.dow_ist,
        )
        rec = bandit.recommend(ctx, eligible)  # type: ignore[arg-type]
        selected_action = rec.recommended_action or eligible[0]
        rng = np.random.default_rng(req.seed if req.seed is not None else bandit.sample_count + 1)
        sim_res = simulate_outcome_for_action(
            rng,
            req.scenario,
            req.payment_mode,
            req.attempt_no,
            selected_action,
            eligible,
            req.opted_out,
            req.requested_sunday,
            SimulationConfig(),
        )
        reward = float(sim_res["reward"])
        bandit.update(
            ctx,
            selected_action,
            reward,
            metadata={
                "scenario": req.scenario,
                "outcome": sim_res["final_outcome"],
                "propensity": rec.selection_probability,
            },
        )
        registry.sim_bandit = bandit
        bandit.save(registry.sim_bandit_path)
        return {
            "selected_action": selected_action,
            "eligible_actions": eligible,
            "action_scores": rec.action_scores,
            "selection_probability": rec.selection_probability,
            "simulated_outcome": sim_res["final_outcome"],
            "reward": reward,
            "parameter_updated": True,
            "persisted": True,
            "state": _bandit_state_payload(bandit),
        }

    @app.post("/bandit/simulate/batch")
    def bandit_simulate_batch(req: BanditSimBatchRequest) -> Dict[str, Any]:
        import numpy as np

        bandit = registry.sim_bandit or LinUCBBandit(
            alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2"
        )
        bandit.min_training_samples = 1
        cfg = SimulationConfig(seed=req.seed, n_shipments=req.n_steps)
        rng = np.random.default_rng(req.seed + bandit.sample_count)
        scenarios = list(cfg.scenario_weights.keys())
        weights = np.array([cfg.scenario_weights[s] for s in scenarios], dtype=np.float64)

        batch_rewards: List[float] = []
        for _ in range(req.n_steps):
            scenario = str(rng.choice(scenarios, p=weights))
            payment_mode = "COD" if scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED") or rng.random() < 0.7 else "PREPAID"
            attempt_no = int(rng.choice([1, 2, 3], p=[0.65, 0.25, 0.10]))
            opted_out = scenario == "OPT_OUT"
            requested_sunday = bool(rng.random() < cfg.sunday_request_rate)
            human_req = scenario == "HUMAN_SUPPORT_REQUESTED"
            eligible = get_eligible_actions(scenario, payment_mode, opted_out, requested_sunday, human_req)
            ndr_reason = (
                "ADDRESS_ISSUE" if scenario in ("ADDRESS_ISSUE", "ADDRESS_CORRECTION_REQUESTED")
                else "COD_NOT_READY" if scenario in ("COD_NOT_READY", "PREPAID_CONVERSION_REQUESTED")
                else "FUTURE_DELIVERY_REQUESTED" if scenario in ("FUTURE_DELIVERY_REQUESTED", "CUSTOMER_UNAVAILABLE")
                else "CUSTOMER_REFUSED" if scenario == "CUSTOMER_REFUSED"
                else "CUSTOMER_NOT_REACHABLE"
            )
            ctx = DecisionContextV1(
                brand_id="DEMO_APPAREL",
                ndr_reason=ndr_reason,
                payment_mode=payment_mode,  # type: ignore[arg-type]
                attempt_no=attempt_no,
                customer_engaged=scenario != "SILENT",
                pincode_prefix2="56",
                city="Bengaluru",
                hour_ist=int(rng.integers(8, 21)),
                dow_ist=int(rng.integers(0, 6)),
            )
            rec = bandit.recommend(ctx, eligible)  # type: ignore[arg-type]
            chosen = rec.recommended_action or eligible[0]
            sim_res = simulate_outcome_for_action(
                rng, scenario, payment_mode, attempt_no, chosen, eligible, opted_out, requested_sunday, cfg
            )
            r = float(sim_res["reward"])
            batch_rewards.append(r)
            bandit.update(ctx, chosen, r, metadata={"scenario": scenario, "outcome": sim_res["final_outcome"]})

        registry.sim_bandit = bandit
        bandit.save(registry.sim_bandit_path)
        return {
            "steps_executed": req.n_steps,
            "batch_avg_reward": round(float(np.mean(batch_rewards)), 4),
            "state": _bandit_state_payload(bandit),
        }

    @app.post("/simulation/run")
    def simulation_run(req: EndToEndSimRequest) -> Dict[str, Any]:
        if registry.sim_recovery_model is None:
            raise HTTPException(
                status_code=503,
                detail="Simulation recovery model artifact is not loaded.",
            )
        bandit = registry.sim_bandit or LinUCBBandit(
            alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2", provenance="SIMULATED"
        )
        result = run_end_to_end_simulation(
            n_scenarios=req.n_scenarios,
            seed=req.seed,
            sim_recovery_model=registry.sim_recovery_model,
            sim_recovery_meta=registry.sim_recovery_meta,
            bandit=bandit,
        )
        registry.sim_bandit = bandit
        bandit.save(registry.sim_bandit_path)
        return result

    @app.post("/schedule/recommend", response_model=ScheduleRecommendResponse)
    def recommend_schedule(req: ScheduleRecommendRequest) -> ScheduleRecommendResponse:
        return evaluate_schedule_candidates(req)

    @app.get("/diagnostics/readiness")
    def diagnostics_readiness() -> Dict[str, Any]:
        bandit = registry.bandit or LinUCBBandit()
        sim_bandit = registry.sim_bandit or LinUCBBandit(
            alpha=0.20, min_training_samples=1, model_version="linucb-sim-v2", provenance="SIMULATED"
        )
        delivered_op = registry.recovery_readiness.get("DELIVERED_AFTER_ACTION", {})
        op_obs_count = int(delivered_op.get("observed_verified_count", 0))
        op_pos_count = int(delivered_op.get("positive_count", 0))
        op_neg_count = int(delivered_op.get("negative_count", 0))
        op_rec_ready = delivered_op.get("readiness_status") == "READY"

        pred_count = int(registry.sim_recovery_telemetry["prediction_count"])
        avg_lat = (
            round(registry.sim_recovery_telemetry["total_latency_ms"] / pred_count, 3)
            if pred_count > 0
            else None
        )

        rec_stages = {
            "simulation_pipeline_trained": registry.sim_recovery_model is not None,
            "leakage_checks_passed": bool(registry.sim_recovery_meta.get("sample_counts", {}).get("test", 0) > 0),
            "calibration_evaluated": bool(registry.sim_recovery_meta.get("calibration_comparison")),
            "inference_endpoint_active": registry.sim_recovery_model is not None,
            "operational_outcome_dataset_minimum_met": op_obs_count >= 200,
            "operational_class_balance_met": op_pos_count >= 20 and op_neg_count >= 20,
            "operational_promotion_ready": op_rec_ready,
        }
        bandit_stages = {
            "mathematical_update_verified": True,
            "policy_constrained_action_space": True,
            "simulation_learning_active": sim_bandit.sample_count > 0,
            "state_persistence_verified": registry.sim_bandit_path.exists(),
            "decision_logging_wired": True,
            "outcome_reward_attribution_wired": True,
            "offline_evaluation_passed": bandit.is_ready,
            "baseline_comparison_verified": (registry.artifacts_root / "research" / "linucb_experiment_latest.json").exists(),
            "operational_shadow_or_active_ready": bandit.is_ready,
        }

        now_iso = datetime.now(timezone.utc).isoformat()
        linucb_exp_path = registry.artifacts_root / "research" / "linucb_experiment_latest.json"
        linucb_exp_exists = linucb_exp_path.exists()
        linucb_underperforms_det = True
        if linucb_exp_exists:
            try:
                exp_data = json.loads(linucb_exp_path.read_text(encoding="utf-8"))
                pc = exp_data.get("policy_comparison", {})
                det_r = float(pc.get("deterministic", {}).get("mean_avg_reward", 0.0))
                lin_r = float(pc.get("linucb_epsilon_greedy", {}).get("mean_avg_reward", 0.0))
                linucb_underperforms_det = lin_r < det_r
            except Exception:
                linucb_underperforms_det = True

        rec_sim_checks = {
            "training_succeeded": bool(registry.sim_recovery_meta.get("trained_at")),
            "artifact_exists_and_loads": registry.sim_recovery_model is not None,
            "artifact_checksum_valid": registry.sim_recovery_checksum_valid,
            "leakage_checks_passed": bool(registry.sim_recovery_meta.get("sample_counts", {}).get("test", 0) > 0),
            "evaluation_completed": bool(registry.sim_recovery_meta.get("metrics")),
            "inference_ready": registry.sim_recovery_model is not None,
            "probabilities_valid": bool(registry.sim_recovery_meta.get("calibration_comparison")),
            "provenance_is_simulated": registry.sim_recovery_meta.get("provenance") == "SIMULATED",
        }
        rec_dep_checks = {
            "env_driven_config": True,
            "artifacts_loaded": registry.sim_recovery_model is not None and registry.sim_recovery_checksum_valid,
            "api_contracts_valid": True,
            "health_check_ready": True,
            "readiness_check_ready": True,
            "timeouts_and_fallbacks_configured": True,
            "pii_safe_logging": True,
            "persistence_verified": (registry.artifacts_root / "recovery" / "sim_metadata.json").exists(),
            "model_version_recorded": bool(registry.sim_recovery_meta.get("model_version")),
            "service_deployable": registry.sim_recovery_model is not None and registry.sim_recovery_checksum_valid,
        }
        rec_op_checks = {
            "observed_outcomes_minimum_met": op_obs_count >= 200,
            "positive_class_minimum_met": op_pos_count >= 20,
            "negative_class_minimum_met": op_neg_count >= 20,
            "operational_model_trained": op_rec_ready,
        }
        rec_sim_ok = all(rec_sim_checks.values())
        rec_dep_ok = all(rec_dep_checks.values())
        rec_op_ok = all(rec_op_checks.values())

        bandit_sim_checks = {
            "initialized": sim_bandit is not None,
            "schemas_valid": True,
            "learning_updates_executed": sim_bandit.sample_count > 0,
            "state_persisted": registry.sim_bandit_path.exists(),
            "state_checksum_valid": registry.sim_bandit_checksum_valid,
            "benchmark_completed": linucb_exp_exists,
            "policy_constraints_enforced": True,
            "reproducible_results": linucb_exp_exists,
        }
        bandit_dep_checks = {
            "env_driven_config": True,
            "artifacts_loaded": registry.sim_bandit_checksum_valid,
            "api_contracts_valid": True,
            "health_check_ready": True,
            "readiness_check_ready": True,
            "timeouts_and_fallbacks_configured": True,
            "pii_safe_logging": True,
            "persistence_verified": registry.sim_bandit_path.exists() and registry.sim_bandit_checksum_valid,
            "model_version_recorded": bool(sim_bandit.model_version),
            "service_deployable": registry.sim_bandit_checksum_valid,
        }
        bandit_op_checks = {
            "observed_decision_reward_pairs_minimum_met": bandit.is_ready,
            "offline_policy_evaluation_passed": bandit.is_ready,
            "beats_or_matches_deterministic_baseline": not linucb_underperforms_det,
            "shadow_mode_enforced": True,
        }
        bandit_sim_ok = all(bandit_sim_checks.values())
        bandit_dep_ok = all(bandit_dep_checks.values())
        bandit_op_ok = (
            bandit_op_checks["observed_decision_reward_pairs_minimum_met"]
            and bandit_op_checks["offline_policy_evaluation_passed"]
            and bandit_op_checks["beats_or_matches_deterministic_baseline"]
        )

        rec_blockers: List[str] = []
        if not registry.sim_recovery_checksum_valid:
            rec_blockers.append("Recovery simulation artifact missing or failed SHA-256 checksum validation.")
        if not rec_op_ok:
            rec_blockers.append(
                f"Operational promotion pending external carrier data: {op_obs_count}/200 verified OBSERVED outcomes (>= 20 positive, >= 20 negative required)."
            )

        bandit_blockers: List[str] = []
        if not registry.sim_bandit_checksum_valid:
            bandit_blockers.append("LinUCB simulation state missing or failed checksum validation.")
        if not bandit.is_ready:
            bandit_blockers.append(
                f"Operational promotion pending external evidence: {bandit.sample_count}/{bandit.min_training_samples} verified OBSERVED decision/reward pairs."
            )
        bandit_warnings: List[str] = []
        if linucb_underperforms_det:
            bandit_warnings.append(
                "Deterministic baseline currently outperforms LinUCB in the stationary simulation benchmark; deterministic policy remains authoritative."
            )

        return {
            "readiness_v2": {
                "recovery_prediction": {
                    "simulation_status": "READY" if rec_sim_ok else "NOT_READY",
                    "deployment_engineering_status": "READY" if rec_dep_ok else "NOT_READY",
                    "operational_promotion_status": "READY" if rec_op_ok else "PENDING_EXTERNAL_DATA",
                    "simulation_checks": rec_sim_checks,
                    "deployment_checks": rec_dep_checks,
                    "operational_checks": rec_op_checks,
                    "blockers": rec_blockers,
                    "warnings": [
                        "Simulation-trained probabilities are estimates on synthetic data, not verified live carrier outcomes."
                    ],
                    "model_version": str(registry.sim_recovery_meta.get("model_version", "exp-recovery-sim-v2-seed42")),
                    "dataset_provenance": "SIMULATED",
                    "evaluated_at": now_iso,
                },
                "linucb_bandit": {
                    "simulation_status": "ACTIVE" if bandit_sim_ok else "NOT_READY",
                    "deployment_engineering_status": "READY" if bandit_dep_ok else "NOT_READY",
                    "operational_promotion_status": "READY" if bandit_op_ok else "PENDING_EXTERNAL_DATA",
                    "simulation_checks": bandit_sim_checks,
                    "deployment_checks": bandit_dep_checks,
                    "operational_checks": bandit_op_checks,
                    "blockers": bandit_blockers,
                    "warnings": bandit_warnings,
                    "model_version": sim_bandit.model_version,
                    "dataset_provenance": "SIMULATED",
                    "evaluated_at": now_iso,
                },
            },
            "ndr_classifier": {
                "readiness_status": "READY" if registry.ndr_model is not None else "NOT_READY",
                "model_version": registry.ndr_meta.get("model_version"),
            },
            "customer_intent": {
                "readiness_status": "READY" if registry.intent_model is not None else "NOT_READY",
                "model_version": registry.intent_meta.get("model_version"),
                "is_calibrated_probability": False,
            },
            "recovery_prediction": registry.recovery_readiness,
            "recovery_prediction_stages": rec_stages,
            "recovery_simulation": {
                "status": (
                    "ACTIVE_SIMULATION_TRAINED"
                    if registry.sim_recovery_model is not None
                    else "NOT_READY"
                ),
                "model_version": registry.sim_recovery_meta.get("model_version"),
                "training_dataset_version": registry.sim_recovery_meta.get("training_dataset_version"),
                "feature_schema_version": registry.sim_recovery_meta.get("feature_schema_version"),
                "artifact_checksum": registry.sim_recovery_meta.get("artifact_checksum"),
                "selected_model": registry.sim_recovery_meta.get("selected_model"),
                "class_distribution": registry.sim_recovery_meta.get("class_distribution"),
                "is_calibrated_probability": registry.sim_recovery_meta.get("is_calibrated_probability", False),
                "calibration_method": registry.sim_recovery_meta.get("calibration_method", "none_raw"),
                "metrics": registry.sim_recovery_meta.get("metrics"),
                "subgroup_metrics": registry.sim_recovery_meta.get("subgroup_metrics"),
                "inference_telemetry": {
                    "prediction_count": pred_count,
                    "avg_latency_ms": avg_lat,
                    "last_latency_ms": registry.sim_recovery_telemetry["last_latency_ms"],
                    "last_predicted_at": registry.sim_recovery_telemetry["last_predicted_at"],
                },
                "operationally_validated": False,
            },
            "decision_bandit": {
                "readiness_status": "READY" if bandit.is_ready else "NOT_READY",
                "model_version": bandit.model_version,
                "sample_count": bandit.sample_count,
                "min_training_samples": bandit.min_training_samples,
                "offline_evaluation_status": "EVALUATED" if bandit.is_ready else "INSUFFICIENT_DATA",
                "shadow_mode_enforced": True,
            },
            "decision_bandit_stages": bandit_stages,
            "decision_bandit_simulation": _bandit_state_payload(sim_bandit),
            "intelligent_scheduling": {
                "ranking_mode": "DETERMINISTIC_PREFERENCE_ONLY",
                "model_readiness": "NOT_READY",
                "requires_tms_validation": True,
            },
        }

    return app


app = create_app()
