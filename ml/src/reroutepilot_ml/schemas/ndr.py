"""Strict Pydantic schemas for NDR intelligence model and inference API."""

from datetime import datetime
from typing import Dict, Literal, Optional
from pydantic import BaseModel, Field

NdrReasonLabel = Literal[
    "ADDRESS_ISSUE",
    "COD_NOT_READY",
    "CUSTOMER_NOT_REACHABLE",
    "CUSTOMER_REFUSED",
    "FUTURE_DELIVERY_REQUESTED",
]


class NdrPredictionRequest(BaseModel):
    brand: str = Field(..., min_length=1, max_length=100)
    attempt_no: int = Field(..., ge=1, le=20)
    payment_mode: Literal["COD", "PREPAID"]
    cod_amount: float = Field(..., ge=0.0, le=500000.0)
    city: str = Field(..., min_length=1, max_length=100)
    pincode: str = Field(..., pattern=r"^[1-9]\d{5}$")
    item_count: int = Field(default=1, ge=1, le=100)
    primary_item_name: str = Field(default="Unknown", min_length=1, max_length=120)
    attempted_at: Optional[datetime] = None


class NdrPredictionResponse(BaseModel):
    predicted_reason: NdrReasonLabel
    probabilities: Dict[str, float]
    confidence: float = Field(..., ge=0.0, le=1.0)
    model_name: str
    model_version: str
    predicted_at: datetime
    note: str = "Enriches authoritative TMS reason_code; never overwrites TMS source."
