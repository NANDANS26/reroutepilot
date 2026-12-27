"""Phase 5: Recovery Decision Intelligence & LinUCB schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from reroutepilot_ml.schemas.recovery import DataProvenance, ReadinessStatus

RecoveryActionCode = Literal[
    "REQUEST_ADDRESS_CONFIRMATION",
    "OFFER_REATTEMPT",
    "OFFER_DELIVERY_SLOT",
    "OFFER_REDIRECT",
    "REQUEST_PREPAID_CONFIRMATION",
    "HUMAN_REVIEW",
]

RECOVERY_ACTIONS: tuple[RecoveryActionCode, ...] = (
    "REQUEST_ADDRESS_CONFIRMATION",
    "OFFER_REATTEMPT",
    "OFFER_DELIVERY_SLOT",
    "OFFER_REDIRECT",
    "REQUEST_PREPAID_CONFIRMATION",
    "HUMAN_REVIEW",
)


class DecisionContextV1(BaseModel):
    context_version: Literal["v1"] = "v1"
    brand_id: str = Field(..., min_length=1, max_length=64)
    ndr_reason: str = Field(..., min_length=1, max_length=64)
    payment_mode: Literal["COD", "PREPAID"]
    attempt_no: int = Field(..., ge=1, le=10)
    customer_intent: Optional[str] = Field(default=None, max_length=64)
    customer_engaged: bool = False
    pincode_prefix2: str = Field(..., min_length=2, max_length=2)
    city: str = Field(..., min_length=1, max_length=120)
    hour_ist: int = Field(..., ge=0, le=23)
    dow_ist: int = Field(..., ge=0, le=6)
    previous_actions: List[RecoveryActionCode] = Field(default_factory=list)
    verified_delivered_history_count: int = Field(default=0, ge=0)
    verified_rto_history_count: int = Field(default=0, ge=0)


class PolicyExclusion(BaseModel):
    action: RecoveryActionCode
    reason: str


class DecisionRecommendRequest(BaseModel):
    context: DecisionContextV1
    eligible_actions: List[RecoveryActionCode] = Field(..., min_length=1)
    policy_exclusions: List[PolicyExclusion] = Field(default_factory=list)
    authoritative_action: RecoveryActionCode
    shadow_mode: bool = True


class DecisionRecommendResponse(BaseModel):
    recommended_action: Optional[RecoveryActionCode] = None
    action_scores: Dict[str, float] = Field(default_factory=dict)
    selection_probability: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    readiness_status: ReadinessStatus
    shadow_mode: bool = True
    matches_authoritative: Optional[bool] = None
    recommended_is_eligible: Optional[bool] = None
    model_version: str
    policy_version: str = "deterministic-policy-v1"
    context_version: Literal["v1"] = "v1"
    data_provenance: DataProvenance = "OBSERVED"
    decided_at: datetime
    missing_evidence: List[str] = Field(default_factory=list)
    note: str
