# ReRoutePilot — Final Known Limitations

1. **Operational ML Readiness (`NOT_READY`)**:
   - **Recovery Prediction** requires at least `200` verified `OBSERVED` post-action `DELIVERED` / `RTO` outcomes (`0 / 200` currently collected). The `exp-recovery-sim-v2-seed42` model is strictly experimental (`SIMULATED`).
   - **LinUCB Decision Bandit** has `0` verified operational decision/reward pairs and underperforms the deterministic baseline in 3-seed offline simulation (`0.2289 ± 0.0116` vs `0.2846 ± 0.0106`). Autonomous execution remains disabled.
2. **External Carrier & Messaging Integrations**:
   - Guided Demo and Customer Playground run against `DRY_RUN_DEMO_TMS` (no live carrier mutations).
   - Customer chat uses the built-in WhatsApp-inspired web interface rather than a live WhatsApp Business API webhook.
   - Carrier slot capacity is treated as `UNKNOWN` when external carrier capacity telemetry is unavailable.
3. **Authentication Scope**:
   - Operations Console login (`<local-OPS_ACCESS_CODE>`) is a local/development demonstration credential that fails closed in `NODE_ENV=production` unless an enterprise SSO/RBAC identity provider is configured.
4. **Pre-Existing Lint Warning**:
   - `apps/backend/src/modules/eval/runEvalCli.ts:26` has `1` pre-existing `no-console` ESLint warning (`0` errors).
