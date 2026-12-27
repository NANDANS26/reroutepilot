# ReRoutePilot ML — Data Audit Report

Generated: `2026-12-24T14:55:49.562997+00:00`

## 1. NDR Events (`data/raw/ndr_events.jsonl`)
- **Valid records**: 2000
- **Unique AWBs**: 2000 (0 duplicate `ndr_id`, 0 invalid records)
- **Missing fields**: `preferred_language` is null on 613 / 2000 records; `courier_remark`, `cod_amount`, `pincode` have 0 missing values.
- **Reason distribution**: {"CUSTOMER_NOT_REACHABLE": 757, "ADDRESS_ISSUE": 462, "FUTURE_DELIVERY_REQUESTED": 270, "CUSTOMER_REFUSED": 266, "COD_NOT_READY": 245}
- **Critical Leakage & Outcome Finding**:
  - `courier_remark` contains only 8 template strings with a 1:1 deterministic mapping to `reason_code`. Using `courier_remark` as a feature causes 100% target leakage; therefore Phase 2 models exclude `courier_remark` and use only pre-remark shipment/attempt features.
  - Independent post-NDR physical delivery outcomes (`DELIVERED` vs `RTO`) are **absent** (`has_independent_delivery_outcomes: false`).

## 2. Protected Gold Conversations (`data/raw/sample_conversations.jsonl`)
- **Conversations**: 300 (0 duplicates, 21 zero-turn `no_reply` cases)
- **Customer messages**: 499
- **Language distribution (conversations)**: {"EN": 94, "HINGLISH": 88, "HI": 69, "TA": 49}
- **Gold action distribution**: {"address_update": 55, "reattempt": 97, "no_reply": 21, "rto": 26, "opt_out": 15, "close_politely": 20, "prepaid": 31, "redirect": 18, "no_promise": 17}
- **Policy**: Strictly held out as `EVALUATION_ONLY_NEVER_TRAIN`.
