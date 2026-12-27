# ML Integration Architecture

## 1. End-to-End Flow
```
Customer / Ops / TMS
       │
       ▼
Node.js + Express Backend (TypeScript)
  ├── Deterministic Policy Engine (decision-registry.ts)  [AUTHORITATIVE]
  ├── Workflow Engine & TMS Client (workflow.engine.ts, tms.client.ts)
  ├── Outcome Ingestion (tms-outcome-collector.ts, carrier-webhook.routes.ts, historical-importer.ts)
  ├── Shadow Decision & Reward Attribution (decision-shadow.service.ts, prisma-decision.sink.ts)
  └── ML Client (ml.client.ts) ──► Python FastAPI ML Service (port 8000)
                                      ├── /predict/ndr
                                      ├── /predict/customer-intent
                                      ├── /predict/recovery (operational gate)
                                      ├── /predict/recovery/simulate (sim_model.joblib)
                                      ├── /recommend/decision (shadow LinUCB)
                                      ├── /bandit/simulate/{state,step,batch}
                                      ├── /schedule/recommend
                                      └── /diagnostics/readiness (7-stage + 9-stage gates)
```

## 2. Hard Architectural Boundaries
1. **LLM / ML Advisory Only:** Neither Gemini nor scikit-learn / LinUCB can directly invoke TMS write endpoints (`reattempt`, `address`, `payment`, `rto`).
2. **Strict Provenance Separation:**
   - Operational PostgreSQL tables (`recovery_outcome_events`, `recovery_outcome_states`, `recovery_decision_logs`, `recovery_reward_events`) and operational ML artifacts (`ml/artifacts/recovery/*_model.joblib`, `ml/artifacts/decision/linucb_model.json`) accept only `OBSERVED` data.
   - Simulation artifacts (`sim_model.joblib`, `linucb_sim_state.json`) are strictly isolated (`provenance = SIMULATED`, `operationally_validated = false`).
3. **Resilient Fallbacks:** If the FastAPI ML service is unreachable or `NOT_READY`, `ml.client.ts` returns safe null/unready fallbacks without blocking deterministic workflows or customer chat.
