# ReRoutePilot — ML Data Governance

## Strict Provenance Isolation

1. **`OBSERVED`**: Genuine operational telemetry from verified TMS/carrier sources.
2. **`PUBLIC_RESEARCH`**: `Cainiao-AI/LaDe` (`apache-2.0`), isolated in `ml/data/public_research/` and `ml/artifacts/research/lade_research_latest.json`.
3. **`SIMULATED`**: Synthetic simulation records, isolated in `ml/data/simulated/` and `ml/artifacts/research/`.

## Enforced Controls

- `check_recovery_readiness` filters strictly to `(provenance == "OBSERVED") & (verification_status == "VERIFIED")`. Verified by `test_governance_simulated_and_public_records_cannot_satisfy_operational_gate`.
- `RecoveryOutcomeService` rejects `SIMULATED` and `PUBLIC_RESEARCH` records from operational `OBSERVED` readiness counts.
- `OpsIntelligencePage.tsx` separates **Model & Policy Readiness** (operational) from **Research & Simulation Lab** (`PUBLIC RESEARCH` / `SIMULATED`).
