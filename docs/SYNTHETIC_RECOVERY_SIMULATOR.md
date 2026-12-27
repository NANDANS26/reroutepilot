# ReRoutePilot — Synthetic Recovery Simulator

## Overview

`ml/src/reroutepilot_ml/simulation/recovery_simulator.py` generates reproducible synthetic NDR recovery journeys (`provenance = "SIMULATED"`, `generator_version = "sim-v1.0.0"`) written to `ml/data/simulated/recovery_sim_seed42.jsonl` (never to operational PostgreSQL tables).

## Supported Scenarios, Actions & Outcomes

- **11 Scenarios**: `CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `CUSTOMER_UNAVAILABLE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_CORRECTION_REQUESTED`, `PREPAID_CONVERSION_REQUESTED`, `OPT_OUT`, `SILENT`, `HUMAN_SUPPORT_REQUESTED`.
- **6 Actions**: `SCHEDULE_REATTEMPT`, `UPDATE_ADDRESS`, `SWITCH_PAYMENT_MODE`, `HUMAN_TAKEOVER`, `OPT_OUT`, `NO_ACTION`.
- **8 Outcomes**: `DELIVERED`, `RTO`, `PENDING`, `CUSTOMER_REFUSED`, `CUSTOMER_OPTED_OUT`, `NO_RESPONSE`, `POLICY_BLOCKED`, `EXECUTION_FAILURE`.
- **Policy Enforcement**: Opt-out blocks outreach; Sunday requests block `SCHEDULE_REATTEMPT` (`POLICY_BLOCKED`); scheduled reattempts can remain `PENDING` rather than automatically becoming `DELIVERED`.
