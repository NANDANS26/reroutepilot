# ReRoutePilot — Scheduling Readiness Report

## Status

**`Operational — Deterministic Scheduling`**

## Implemented Rules & Guarantees

- **Date Window**: Today through 3 days ahead in IST (`today..+3d`).
- **Sunday Exclusion**: Sundays are excluded in both backend validation (`SchedulingService` + `validateReattemptSelection`) and the frontend scheduling UI (`CustomerChatExperience.tsx` disables Sundays with strikethrough and explanatory title).
- **Supported Slots**: `MORNING`, `AFTERNOON`, and `EVENING`.
- **Duplicate Prevention**: Idempotency keys (`TmsIdempotencyService` and `SchedulingService.attemptBooking`) prevent duplicate bookings.
- **Honest Capacity Representation**: Carrier slot capacity is not fabricated (`Slot capacity verified by carrier upon dispatch`; `UNKNOWN_CAPACITY` preserved when no authoritative capacity source exists).
- **Outcome Separation**: A scheduled reattempt (`REATTEMPT_SCHEDULED`) is never presented or counted as a completed physical delivery (`DELIVERED`).
