"""Strict Pydantic schemas for Customer Understanding intent model and inference API."""

from datetime import datetime
from typing import List, Literal, Optional
from pydantic import BaseModel, Field

CustomerIntentLabel = Literal[
    "REQUEST_REATTEMPT",
    "ADDRESS_UPDATE",
    "REQUEST_PREPAID",
    "REFUSAL",
    "OPT_OUT",
    "CONFIRMATION",
    "ASK_CLARIFICATION",
    "OTHER",
]

LanguageHint = Literal["EN", "HI", "HINGLISH", "TA", "UNKNOWN"]


class AlternativeIntent(BaseModel):
    intent: CustomerIntentLabel
    score: float = Field(..., ge=0.0, le=1.0)


class CustomerIntentRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1000)
    language_hint: Optional[LanguageHint] = None
    ndr_reason_hint: Optional[str] = Field(default=None, max_length=64)


class CustomerIntentResponse(BaseModel):
    predicted_intent: CustomerIntentLabel
    score: float = Field(..., ge=0.0, le=1.0)
    top_alternatives: List[AlternativeIntent]
    requires_clarification: bool
    detected_script: LanguageHint
    model_name: str
    model_version: str
    predicted_at: datetime
    is_calibrated_probability: bool = False
