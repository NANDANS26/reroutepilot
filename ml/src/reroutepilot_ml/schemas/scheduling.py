"""Phase 6: Intelligent Delivery Scheduling schemas."""

from __future__ import annotations

from datetime import date, datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from reroutepilot_ml.schemas.recovery import DataProvenance, ReadinessStatus

DeliverySlotLiteral = Literal["MORNING", "AFTERNOON", "EVENING"]
SlotAvailabilityStatus = Literal[
    "AVAILABLE",
    "FULL",
    "CLOSED",
    "SUNDAY_EXCLUDED",
    "HOLIDAY_EXCLUDED",
    "NEEDS_TMS_VALIDATION",
    "UNKNOWN",
]


class KnownSlotCapacityInput(BaseModel):
    service_date_ist: date
    slot: DeliverySlotLiteral
    total_capacity: Optional[int] = Field(default=None, ge=0)
    assigned_count: int = Field(default=0, ge=0)
    is_verified: bool = False
    provenance: DataProvenance = "OBSERVED"
    source_system: str = "LOCAL_UNVERIFIED"


class ScheduleRecommendRequest(BaseModel):
    brand_id: str = Field(..., min_length=1, max_length=64)
    pincode: str = Field(..., min_length=6, max_length=6, pattern=r"^\d{6}$")
    pincode_serviceable: Optional[bool] = None
    reference_date_ist: Optional[date] = None
    preferred_date_ist: Optional[date] = None
    preferred_slot: Optional[DeliverySlotLiteral] = None
    holidays_ist: List[date] = Field(default_factory=list)
    known_capacities: List[KnownSlotCapacityInput] = Field(default_factory=list)
    max_window_days: int = Field(default=3, ge=0, le=7)


class EvaluatedSlotCandidate(BaseModel):
    service_date_ist: date
    slot: DeliverySlotLiteral
    availability_status: SlotAvailabilityStatus
    eligible_for_tms_validation: bool
    preference_rank: int
    reason_codes: List[str] = Field(default_factory=list)
    provenance: DataProvenance = "OBSERVED"


class ScheduleRecommendResponse(BaseModel):
    pincode: str
    reference_date_ist: date
    ranking_mode: Literal["DETERMINISTIC_PREFERENCE_ONLY"] = "DETERMINISTIC_PREFERENCE_ONLY"
    model_readiness: ReadinessStatus = "NOT_READY"
    requires_customer_confirmation: bool = True
    requires_tms_validation: bool = True
    candidates: List[EvaluatedSlotCandidate]
    recommended_candidate: Optional[EvaluatedSlotCandidate] = None
    generated_at: datetime
    note: str
