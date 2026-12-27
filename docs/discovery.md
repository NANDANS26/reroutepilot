# ReRoutePilot — Client Discovery Note

## 1. Business Problem
Dellivery fulfills shipments for roughly **2,000 D2C brands**. Approximately **18% of Cash-on-Delivery (COD) orders fail their first delivery attempt**, triggering Non-Delivery Reports (NDRs). Each unrecovered shipment that converts into Return-to-Origin (RTO) costs the brand **₹150–₹200** in reverse freight, operational handling, and lost conversion. Manual outbound calling cannot scale across regional languages or enforce consistent TMS update hygiene.

## 2. Stakeholders
- **D2C Brand Partners**: Need higher delivery recovery, lower RTO cost, and strict adherence to brand tone, language, and allowed actions (e.g., whether prepaid conversion or RTO is permitted).
- **End Customers**: Expect clear, polite communication in their preferred language (`EN`, `HI`, `HINGLISH`, `TA`) without spam or broken promises.
- **Operations Staff**: Need visibility into open NDRs, conversation history, uncertain TMS writes (`UNKNOWN`), and a manual takeover/resume workflow.

## 3. Existing Workflow & NDR Categories
Failed deliveries enter the Transport Management System (TMS) with one of six reason categories:
1. `CUSTOMER_NOT_REACHABLE` — Customer did not answer or phone was off.
2. `ADDRESS_ISSUE` — Incomplete or incorrect street/landmark/pincode.
3. `FUTURE_DELIVERY_REQUESTED` — Customer asked for delivery on a later date/slot.
4. `COD_NOT_READY` — Customer lacked cash at the doorstep.
5. `CUSTOMER_REFUSED` — Customer refused the parcel.
6. `OTHER` — Unclassified delivery exception requiring clarification or human review.

## 4. Business Constraints
- **Supported Languages**: English, Hindi (Devanagari), Hinglish (Romanized), Tamil (Tamil script).
- **Scheduling Rules (IST)**: Reattempts allowed from `today` through `+3 days` IST; Sundays rejected; valid slots are `morning`, `afternoon`, `evening`.
- **Confirmation Gate**: No TMS write-back (reattempt, address update, prepaid switch, RTO) may execute without explicit customer confirmation.
- **Reminder Policy**: At most **one** automated reminder per unanswered NDR conversation, suppressed immediately on reply, `STOP` opt-out, takeover, or resolution.
- **Safety & Privacy**: Zero refund/discount promises; strict `STOP` opt-out; no raw PII or secrets in LLM prompts or logs.
- **TMS Limits**: `30 requests/minute`, `50 records/page`, `Idempotency-Key` required on writes, and safe reconciliation for lost responses.

## 5. Success Metrics & Proposed Solution
- **Primary Metrics**: Outcome accuracy across the 300-conversation benchmark, zero safety violations, verified TMS action rate, physical delivery rate (`Shipment.status === DELIVERED`), and LLM cost per verified rescued shipment.
- **Solution (ReRoutePilot)**: A modular monolith combining a WhatsApp-style web customer chat, Gemini structured-output NLU, deterministic backend validators/state machine, idempotent TMS reliability engine, persistent PostgreSQL reminder worker, and an internal Operations Console.

## 6. Assumptions & Limitations
- Customer engagement runs over a **WhatsApp-style web chat UI**; live WhatsApp Business API (WABA) transport is out of scope for the pilot.
- Pilot data (`2,000` NDR events and `300` sample conversations) is synthetic and does not include post-reattempt physical delivery webhooks.
