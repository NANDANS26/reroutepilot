"""Phase 4: Leakage-safe recovery outcome ingestion, validation, and target construction."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

import pandas as pd

from reroutepilot_ml.schemas.recovery import (
    DataProvenance,
    OutcomeVerificationStatus,
    RecoveryOutcomeEventInput,
    RecoveryOutcomeType,
    RecoveryTargetName,
)


@dataclass
class IngestionRecordResult:
    status: Literal["ACCEPTED", "DUPLICATE", "CONFLICT", "REJECTED"]
    event: Optional[RecoveryOutcomeEventInput] = None
    reason: Optional[str] = None


@dataclass
class ShipmentOutcomeState:
    shipment_id: str
    brand_id: str
    customer_engaged: bool = False
    action_accepted: bool = False
    reattempt_scheduled: bool = False
    delivered_confirmed: bool = False
    rto_confirmed: bool = False
    current_outcome: RecoveryOutcomeType = "UNKNOWN"
    verification_status: OutcomeVerificationStatus = "UNVERIFIED"
    provenance: DataProvenance = "OBSERVED"
    has_conflict: bool = False
    events: List[RecoveryOutcomeEventInput] = field(default_factory=list)


class OutcomeIngestionStore:
    """In-memory idempotent outcome store with conflict detection and error logging."""

    def __init__(self) -> None:
        self._seen_keys: Dict[str, RecoveryOutcomeEventInput] = {}
        self._states: Dict[str, ShipmentOutcomeState] = {}
        self.errors: List[Dict[str, Any]] = []

    def ingest(self, event: RecoveryOutcomeEventInput) -> IngestionRecordResult:
        if event.idempotency_key in self._seen_keys:
            return IngestionRecordResult(
                status="DUPLICATE",
                event=self._seen_keys[event.idempotency_key],
                reason="Duplicate idempotency_key.",
            )

        if event.action_timestamp and event.occurred_at < event.action_timestamp:
            err = {
                "idempotency_key": event.idempotency_key,
                "source_system": event.source_system,
                "error_code": "INVALID_TIMESTAMP_ORDER",
                "error_message": "occurred_at precedes action_timestamp.",
            }
            self.errors.append(err)
            return IngestionRecordResult(status="REJECTED", reason=err["error_message"])

        # Only verified TMS events may establish DELIVERED or RTO
        if event.outcome_type in ("DELIVERED", "RTO"):
            is_tms_verified = (
                event.verification_status == "VERIFIED"
                and event.source_system.upper().startswith("TMS")
            )
            if not is_tms_verified:
                err = {
                    "idempotency_key": event.idempotency_key,
                    "source_system": event.source_system,
                    "error_code": "UNVERIFIED_TERMINAL_OUTCOME",
                    "error_message": f"{event.outcome_type} requires VERIFIED TMS source.",
                }
                self.errors.append(err)
                return IngestionRecordResult(status="REJECTED", reason=err["error_message"])

        state = self._states.get(event.shipment_id)
        if state is None:
            state = ShipmentOutcomeState(
                shipment_id=event.shipment_id,
                brand_id=event.brand_id,
                provenance=event.provenance,
            )
            self._states[event.shipment_id] = state
        elif state.brand_id != event.brand_id:
            err = {
                "idempotency_key": event.idempotency_key,
                "source_system": event.source_system,
                "error_code": "TENANT_MISMATCH",
                "error_message": "Event brand_id does not match existing shipment brand_id.",
            }
            self.errors.append(err)
            return IngestionRecordResult(status="REJECTED", reason=err["error_message"])

        conflict_reason: Optional[str] = None
        if event.outcome_type == "DELIVERED" and state.rto_confirmed:
            conflict_reason = "DELIVERED received after verified RTO."
        elif event.outcome_type == "RTO" and state.delivered_confirmed:
            conflict_reason = "RTO received after verified DELIVERED."

        self._seen_keys[event.idempotency_key] = event
        state.events.append(event)

        if conflict_reason:
            state.has_conflict = True
            state.verification_status = "CONFLICTING"
            self.errors.append(
                {
                    "idempotency_key": event.idempotency_key,
                    "source_system": event.source_system,
                    "error_code": "CONFLICTING_OUTCOME",
                    "error_message": conflict_reason,
                }
            )
            return IngestionRecordResult(
                status="CONFLICT",
                event=event,
                reason=conflict_reason,
            )

        if event.outcome_type == "CUSTOMER_ENGAGED":
            state.customer_engaged = True
            if state.current_outcome in ("UNKNOWN", "UNRESOLVED"):
                state.current_outcome = "CUSTOMER_ENGAGED"
        elif event.outcome_type == "ACTION_ACCEPTED":
            state.action_accepted = True
            if state.current_outcome in ("UNKNOWN", "UNRESOLVED", "CUSTOMER_ENGAGED"):
                state.current_outcome = "ACTION_ACCEPTED"
        elif event.outcome_type == "REATTEMPT_SCHEDULED":
            state.reattempt_scheduled = True
            if not state.delivered_confirmed and not state.rto_confirmed:
                state.current_outcome = "REATTEMPT_SCHEDULED"
        elif event.outcome_type == "DELIVERED":
            state.delivered_confirmed = True
            state.current_outcome = "DELIVERED"
            state.verification_status = "VERIFIED"
        elif event.outcome_type == "RTO":
            state.rto_confirmed = True
            state.current_outcome = "RTO"
            state.verification_status = "VERIFIED"
        elif event.outcome_type in ("UNRESOLVED", "UNKNOWN"):
            if not state.delivered_confirmed and not state.rto_confirmed:
                state.current_outcome = event.outcome_type

        return IngestionRecordResult(status="ACCEPTED", event=event)

    def get_state(self, shipment_id: str) -> Optional[ShipmentOutcomeState]:
        return self._states.get(shipment_id)

    def all_states(self) -> List[ShipmentOutcomeState]:
        return list(self._states.values())


def build_leakage_safe_target_frame(
    records: Sequence[Dict[str, Any]],
    target: RecoveryTargetName,
) -> pd.DataFrame:
    """
    Build a training/evaluation DataFrame for one independent recovery target.
    Drops any feature/event recorded after `prediction_timestamp` to prevent future leakage.
    """
    rows: List[Dict[str, Any]] = []
    for rec in records:
        pred_ts = pd.Timestamp(rec["prediction_timestamp"])
        if pred_ts.tzinfo is None:
            pred_ts = pred_ts.tz_localize("UTC")

        # Filter out post-prediction events if event history is attached
        prior_events = []
        for ev in rec.get("events", []):
            ev_ts = pd.Timestamp(ev["occurred_at"])
            if ev_ts.tzinfo is None:
                ev_ts = ev_ts.tz_localize("UTC")
            if ev_ts <= pred_ts:
                prior_events.append(ev)

        if target == "CUSTOMER_ENGAGED":
            label = rec.get("label_customer_engaged")
        elif target == "ACTION_ACCEPTED":
            label = rec.get("label_action_accepted")
        elif target == "DELIVERED_AFTER_ACTION":
            label = rec.get("label_delivered_after_action")
        else:
            label = rec.get("label_rto")

        if label is None:
            continue

        # Never treat REATTEMPT_SCHEDULED alone as DELIVERED
        if target == "DELIVERED_AFTER_ACTION" and rec.get("outcome_status") == "REATTEMPT_SCHEDULED":
            if not rec.get("verified_delivered", False):
                label = 0

        rows.append(
            {
                "shipment_id": str(rec["shipment_id"]),
                "brand": str(rec["brand"]),
                "reason_code": str(rec["reason_code"]),
                "payment_mode": str(rec["payment_mode"]),
                "cod_amount": float(rec.get("cod_amount", 0.0)),
                "attempt_no": int(rec["attempt_no"]),
                "city": str(rec["city"]),
                "pincode_prefix2": str(rec["pincode"])[:2],
                "action_attempted": str(rec.get("action_attempted") or "NONE"),
                "prior_event_count": len(prior_events),
                "prediction_timestamp": pred_ts.isoformat(),
                "provenance": str(rec.get("provenance", "OBSERVED")),
                "verification_status": str(rec.get("verification_status", "UNVERIFIED")),
                "label": int(label),
            }
        )

    return pd.DataFrame(rows)
