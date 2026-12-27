"""Phase 4: Recovery Prediction Intelligence schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

DataProvenance = Literal["OBSERVED", "INFERRED", "SIMULATED"]
RecoveryOutcomeType = Literal[
    "CUSTOMER_ENGAGED",
    "ACTION_ACCEPTED",
    "REATTEMPT_SCHEDULED",
    "DELIVERED",
    "RTO",
    "UNRESOLVED",
    "UNKNOWN",
]
OutcomeVerificationStatus = Literal["VERIFIED", "UNVERIFIED", "CONFLICTING"]
ReadinessStatus = Literal["READY", "NOT_READY"]
RecoveryTargetName = Literal[
    "CUSTOMER_ENGAGED",
    "ACTION_ACCEPTED",
    "DELIVERED_AFTER_ACTION",
    "RTO",
]

RECOVERY_TARGETS: tuple[RecoveryTargetName, ...] = (
    "CUSTOMER_ENGAGED",
    "ACTION_ACCEPTED",
    "DELIVERED_AFTER_ACTION",
    "RTO",
)


class RecoveryOutcomeEventInput(BaseModel):
    idempotency_key: str = Field(..., min_length=4, max_length=128)
    shipment_id: str = Field(..., min_length=1, max_length=128)
    brand_id: str = Field(..., min_length=1, max_length=128)
    ndr_event_id: Optional[str] = Field(default=None, max_length=128)
    conversation_id: Optional[str] = Field(default=None, max_length=128)
    outcome_type: RecoveryOutcomeType
    verification_status: OutcomeVerificationStatus = "UNVERIFIED"
    provenance: DataProvenance = "OBSERVED"
    source_system: str = Field(..., min_length=1, max_length=64)
    source_event_ref: Optional[str] = Field(default=None, max_length=128)
    action_attempted: Optional[str] = Field(default=None, max_length=64)
    action_timestamp: Optional[datetime] = None
    occurred_at: datetime
    metadata: Optional[Dict[str, Any]] = None


class RecoveryPredictionRequest(BaseModel):
    target: RecoveryTargetName = "DELIVERED_AFTER_ACTION"
    brand: str = Field(..., min_length=1, max_length=64)
    reason_code: str = Field(..., min_length=1, max_length=64)
    payment_mode: Literal["COD", "PREPAID"]
    cod_amount: float = Field(default=0.0, ge=0.0)
    attempt_no: int = Field(..., ge=1, le=10)
    city: str = Field(..., min_length=1, max_length=120)
    pincode: str = Field(..., min_length=3, max_length=10)
    action_attempted: Optional[str] = Field(default=None, max_length=64)
    prediction_timestamp: Optional[datetime] = None


class RecoveryPredictionResponse(BaseModel):
    target_name: RecoveryTargetName
    score: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    model_version: str
    prediction_timestamp: datetime
    feature_data_version: str
    readiness_status: ReadinessStatus
    is_calibrated_probability: bool = False
    calibration_status: str = "UNAVAILABLE"
    data_provenance: DataProvenance = "OBSERVED"
    reason_codes: List[str] = Field(default_factory=list)
    missing_evidence: List[str] = Field(default_factory=list)
    note: str
