"""Phase 6: Deterministic delivery scheduling feasibility & preference ranking."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Tuple

from reroutepilot_ml.schemas.scheduling import (
    DeliverySlotLiteral,
    EvaluatedSlotCandidate,
    KnownSlotCapacityInput,
    ScheduleRecommendRequest,
    ScheduleRecommendResponse,
    SlotAvailabilityStatus,
)

ALLOWED_SLOTS: tuple[DeliverySlotLiteral, ...] = ("MORNING", "AFTERNOON", "EVENING")


def _ist_today() -> date:
    ist_now = datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)
    return ist_now.date()


def evaluate_schedule_candidates(req: ScheduleRecommendRequest) -> ScheduleRecommendResponse:
    ref_date = req.reference_date_ist or _ist_today()
    holiday_set = set(req.holidays_ist)

    cap_index: Dict[Tuple[date, DeliverySlotLiteral], KnownSlotCapacityInput] = {
        (c.service_date_ist, c.slot): c for c in req.known_capacities
    }

    raw_candidates: List[EvaluatedSlotCandidate] = []
    for day_offset in range(0, req.max_window_days + 1):
        service_date = ref_date + timedelta(days=day_offset)
        is_sunday = service_date.weekday() == 6
        is_holiday = service_date in holiday_set

        for slot in ALLOWED_SLOTS:
            reasons: List[str] = []
            status: SlotAvailabilityStatus
            eligible_for_tms = False
            provenance = "OBSERVED"

            if req.pincode_serviceable is False:
                status = "CLOSED"
                reasons.append("PINCODE_UNSERVICEABLE")
            elif is_sunday:
                status = "SUNDAY_EXCLUDED"
                reasons.append("SUNDAY_NOT_ALLOWED")
            elif is_holiday:
                status = "HOLIDAY_EXCLUDED"
                reasons.append("HOLIDAY_EXCLUDED")
            else:
                cap = cap_index.get((service_date, slot))
                if cap is not None:
                    provenance = cap.provenance
                    if (
                        cap.is_verified
                        and cap.total_capacity is not None
                        and cap.assigned_count >= cap.total_capacity
                    ):
                        status = "FULL"
                        reasons.append("VERIFIED_CAPACITY_FULL")
                    elif (
                        cap.is_verified
                        and cap.total_capacity is not None
                        and cap.assigned_count < cap.total_capacity
                    ):
                        status = "AVAILABLE"
                        eligible_for_tms = True
                        reasons.append("VERIFIED_LOCAL_CAPACITY_AVAILABLE_REQUIRES_TMS")
                    else:
                        status = "NEEDS_TMS_VALIDATION"
                        eligible_for_tms = True
                        reasons.append("LOCAL_CAPACITY_UNVERIFIED")
                else:
                    if req.pincode_serviceable is True:
                        status = "NEEDS_TMS_VALIDATION"
                        eligible_for_tms = True
                        reasons.append("TMS_NO_SLOT_CAPACITY_ENDPOINT")
                    else:
                        status = "UNKNOWN"
                        eligible_for_tms = True
                        reasons.append("CAPACITY_AND_SERVICEABILITY_UNVERIFIED")

            raw_candidates.append(
                EvaluatedSlotCandidate(
                    service_date_ist=service_date,
                    slot=slot,
                    availability_status=status,
                    eligible_for_tms_validation=eligible_for_tms,
                    preference_rank=0,
                    reason_codes=reasons,
                    provenance=provenance,  # type: ignore[arg-type]
                )
            )

    def _sort_key(c: EvaluatedSlotCandidate) -> Tuple[int, int, int, int, int]:
        eligible_priority = 0 if c.eligible_for_tms_validation else 1
        pref_date_match = 0 if (req.preferred_date_ist and c.service_date_ist == req.preferred_date_ist) else 1
        pref_slot_match = 0 if (req.preferred_slot and c.slot == req.preferred_slot) else 1
        date_delta = (c.service_date_ist - ref_date).days
        slot_order = ALLOWED_SLOTS.index(c.slot)
        return (eligible_priority, pref_date_match, pref_slot_match, date_delta, slot_order)

    ordered = sorted(raw_candidates, key=_sort_key)
    ranked: List[EvaluatedSlotCandidate] = []
    for idx, item in enumerate(ordered, start=1):
        ranked.append(item.model_copy(update={"preference_rank": idx}))

    recommended = next((c for c in ranked if c.eligible_for_tms_validation), None)
    return ScheduleRecommendResponse(
        pincode=req.pincode,
        reference_date_ist=ref_date,
        ranking_mode="DETERMINISTIC_PREFERENCE_ONLY",
        model_readiness="NOT_READY",
        requires_customer_confirmation=True,
        requires_tms_validation=True,
        candidates=ranked,
        recommended_candidate=recommended,
        generated_at=datetime.now(timezone.utc),
        note=(
            "Deterministic feasibility and preference ordering only. "
            "Capacity cannot be assumed without TMS confirmation; customer confirmation and TMS validation are mandatory."
        ),
    )
