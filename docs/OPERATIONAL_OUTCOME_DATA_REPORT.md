# Operational Outcome Data Report

## 1. TMS Sandbox Capability Verification
- **Endpoint Probed:** `https://d2fx6o52qv8n2b.cloudfront.net/health` returned `HTTP 200 {"ok":true}`.
- **Read/Write Capabilities:** The TMS sandbox supports NDR listing/intake, shipment lookup, pincode serviceability, and reattempt/address/payment/RTO write-back operations.
- **Critical Gap:** The sandbox does **not** generate real-world physical carrier delivery completions (`DELIVERED`) or completed RTO physical scan webhooks after reattempt scheduling. Scheduling a reattempt (`REATTEMPT_SCHEDULED`) is an intermediate workflow action and is **never** conflated with `DELIVERED`.

## 2. Live Database Telemetry Snapshot
- Operational verified `DELIVERED` / `RTO` outcomes: `0 / 200` required for Recovery Prediction.
- Operational verified decision/reward pairs: `0 / 100` required for LinUCB OPE.
- Scheduled reattempts are tracked separately from physical delivery outcomes.

## 3. Hardened Ingestion Pipelines
1. **TMS Outcome Collector (`apps/backend/src/modules/intelligence/tms-outcome-collector.ts`):**
   - Polls closed and open NDRs, fetches shipment timeline/status, maps terminal events (`DELIVERED`, `RTO`) with `provenance = OBSERVED` and `verificationStatus = VERIFIED`.
   - Deduplicates via `tms-outcome:<awb>:<event>:<timestamp>`.
   - Triggers `DecisionShadowService.attributeShipmentOutcomeReward` on `ACCEPTED` `DELIVERED`/`RTO` outcomes.
2. **Carrier Webhook (`apps/backend/src/modules/intelligence/carrier-webhook.routes.ts`):**
   - Enforces `x-webhook-signature` (timing-safe HMAC-SHA256 over raw body), `x-webhook-timestamp` replay window (`maxSkewSeconds = 300`), Zod schema validation, and optional `authorizedSource` check.
   - Derives `VERIFIED` status strictly from cryptographic verification + authorized source, never caller payload.
3. **Historical Outcome Importer (`apps/backend/src/modules/intelligence/historical-importer.ts`):**
   - Supports `dryRun`, brand-scope enforcement, timestamp ordering validation (`outcomeTimestamp >= actionTimestamp`), conflict detection (`DELIVERED` after `RTO` or vice versa), and delayed reward attribution.
4. **Dead-Letter Visibility:**
   - Invalid timestamp orders, unverified terminal outcomes, and tenant mismatches are persisted in `outcome_ingestion_errors` and surfaced via `operationalOverview.ingestionErrorCount`.
