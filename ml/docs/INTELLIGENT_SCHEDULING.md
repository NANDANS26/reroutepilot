# Phase 6 — Intelligent Delivery Scheduling

## 1. Data Architecture (`delivery_holidays`, `delivery_slot_capacities`, `delivery_slot_bookings`)
Tracks `brand_id`, `pincode`, `service_date_ist` (`DATE`), `slot` (`MORNING | AFTERNOON | EVENING`), `courier_ref`, `total_capacity`, `assigned_count`, `availability_status`, `source_system`, `is_verified`, `provenance` (`OBSERVED | INFERRED | SIMULATED`), and `slot_outcome`.

## 2. Deterministic Feasibility Rules
1. **Date Window**: `reference_date_ist` through `+3` days inclusive (configurable up to 7 days).
2. **Sunday Exclusion**: Sundays always return `SUNDAY_EXCLUDED` (`eligible_for_tms_validation = false`).
3. **Holiday Exclusion**: Configured `DeliveryHoliday` dates return `HOLIDAY_EXCLUDED`.
4. **Pincode Serviceability**: `pincode_serviceable == false` returns `CLOSED`.
5. **Capacity Verification**: The TMS sandbox exposes no courier capacity or slot-availability endpoint. Whenever verified capacity is absent or unverified, slots return `NEEDS_TMS_VALIDATION` or `UNKNOWN` — **never** `AVAILABLE`.

## 3. Recommendation & Safety (`POST /schedule/recommend`, `POST /api/ops/intelligence/schedule/recommend`)
- `ranking_mode`: `DETERMINISTIC_PREFERENCE_ONLY` (`model_readiness: NOT_READY`, as no labelled slot-outcome dataset exists).
- Ranks eligible/`NEEDS_TMS_VALIDATION` slots by customer `preferred_date_ist`, `preferred_slot`, earliest date, and `MORNING -> AFTERNOON -> EVENING`.
- **Booking Safety**: Recommendations never auto-book. `SchedulingService.confirmBookingSafely` requires `customerConfirmed == true`, `tmsValidated == true`, non-Sunday date, and unique `idempotencyKey`.
