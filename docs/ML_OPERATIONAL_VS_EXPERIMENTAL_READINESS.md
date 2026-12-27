# ReRoutePilot — ML Operational vs Experimental Readiness

## Strict Evidence Separation

| Capability | Experimental Status | Operational Deployment | Evidence Gate |
| :--- | :--- | :--- | :--- |
| **NDR Classifier** | N/A | `READY` | Trained on leakage-free NDR dataset; active in shadow/classification pipeline |
| **Customer Intent** | N/A | `READY` | Multilingual intent + entity extraction; active in agent orchestrator |
| **Recovery Prediction** | `EXPERIMENTAL MODEL AVAILABLE` | `NOT_READY` | `0 / 200 verified observed post-action outcomes` (simulated `598` terminal samples from `800` synthetic shipments) |
| **LinUCB Decision Bandit** | `EVALUATED — UNDERPERFORMS DETERMINISTIC BASELINE` | `NOT_READY` | `0 verified operational decision/reward pairs` (3-seed offline eval: LinUCB `0.2289 ± 0.0116` vs Deterministic `0.2846 ± 0.0106`) |
| **Scheduling** | Deterministic | `OPERATIONAL` | Enforces today–3d IST window, Sunday exclusion, morning/afternoon/evening slots, duplicate prevention |

Operational readiness thresholds remain unchanged (`200` verified `OBSERVED` outcomes for Recovery Prediction; verified operational reward pairs and superior offline evaluation for LinUCB). Neither `SIMULATED` nor `PUBLIC_RESEARCH` artifacts can unlock autonomous execution.
