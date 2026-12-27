# Data Dictionary

## 1. NDR Intelligence Features (`ndr_events.jsonl`, `N = 2,000`)
- `brand` (categorical): D2C brand name (`Wakefit`, `boAt`, `Bewakoof`, etc.)
- `payment_mode` (categorical): `COD` or `PREPAID`
- `city` (categorical): Delivery city
- `pincode_prefix2` (categorical): First 2 digits of 6-digit Indian postal code
- `primary_item_name` (categorical): First item name in shipment
- `attempt_no` (numeric): Delivery attempt number (`1..20`)
- `cod_amount` (numeric): COD amount in INR (`0` for `PREPAID`)
- `item_count` (numeric): Number of line items
- `attempted_hour_ist` (numeric): Attempt hour in IST (`0..23`)
- `attempted_dow_ist` (numeric): Day of week in IST (`0..6`)
- **Excluded Leakage Fields**: `courier_remark` (1:1 deterministic template with `reason_code`), `ndr_id`, `awb`, `attempted_at`.
- **Target**: `reason_code` (`ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_NOT_REACHABLE`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`).

## 2. Customer Intent Features & Labels
- **Input**: `text_norm` (NFKC-normalized, whitespace-collapsed, lowercased, PII-masked text preserving Devanagari, Tamil, Roman/Hinglish, and negation).
- **Labels (8 intents)**: `REQUEST_REATTEMPT`, `ADDRESS_UPDATE`, `REQUEST_PREPAID`, `REFUSAL`, `OPT_OUT`, `CONFIRMATION`, `ASK_CLARIFICATION`, `OTHER`.
