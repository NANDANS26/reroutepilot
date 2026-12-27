# ReRoutePilot — Zero-Cost ML Test Report

## Reproducible Commands

```powershell
$env:PYTHONPATH="ml/src"
ml\.venv\Scripts\python.exe ml/scripts/run_zero_cost_experiments.py
ml\.venv\Scripts\python.exe -m pytest ml/tests -v
npm run db:validate
npm run typecheck
npm run lint
npm run build
npm test
npx.cmd playwright test
```

## Observed Results

- **Python ML `pytest ml/tests -v`**: **18 passed** (exit code `0`: `test_ml_pipeline.py`: 5, `test_phases_4_6.py`: 7, `test_zero_cost_ml.py`: 6).
- **Database & Schema (`npm run db:validate`, `npx prisma migrate status`)**: Valid, `6 migrations found`, `Database schema is up to date!` (exit code `0`).
- **Typecheck, Lint & Build (`npm run typecheck`, `npm run lint`, `npm run build`)**: Exit code `0` (`0` lint errors, `1` pre-existing `no-console` warning in `runEvalCli.ts`).
- **Backend & Frontend Vitest (`npm test`)**: Backend `16` files / `172` tests passed; Frontend `3` files / `7` tests passed (exit code `0`).
- **Playwright Live E2E (`npx.cmd playwright test`)**: **5 passed** (`50.1s`, exit code `0`), including `/ops/intelligence` `Research & Simulation Lab` (`EXPERIMENTAL` badge, `Refresh Artifacts`, `PUBLIC RESEARCH`, `SIMULATED`, desktop `1440x900` + laptop `1366x768` overflow checks, and `11b-ops-intelligence-research-lab.png` visual inspection).
- **Operational Readiness Statuses**:
  - Recovery Prediction Operational: `NOT_READY` (`0 / 200` verified observed outcomes).
  - LinUCB Operational: `NOT_READY` (`0` verified operational reward pairs).
  - Experimental Research Readiness: `READY` (`PUBLIC_RESEARCH` LaDe slice + `SIMULATED` recovery & LinUCB offline benchmarks).
