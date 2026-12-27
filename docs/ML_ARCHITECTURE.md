# ReRoutePilot — AI & ML Architecture

1. **Gemini LLM (`AgentOrchestrator`):** Multilingual language understanding & response generation (English, Hindi, Hinglish, Tamil) with strict Zod structured JSON output and confidence fallback (`CLARIFICATION_REQUIRED`). Never calls TMS APIs directly.
2. **NDR Classifier (`ml/artifacts/ndr/`):** `READY` — Logistic Regression classifying NDR reason codes without `courier_remark` target leakage.
3. **Customer Intent Classifier (`ml/artifacts/customer_intent/`):** `READY` — Subword n-gram SGD classifier trained on synthetic multilingual utterances (strictly separated from the 499 held-out gold utterances).
4. **Recovery Prediction (`ml/artifacts/recovery/sim_model.joblib`):**
   - **Simulation Status:** `READY` (`exp-recovery-sim-v2-seed42`, `logistic_regression` + `isotonic` calibration; Test: Acc `0.8157`, Macro-F1 `0.7236`, ROC-AUC `0.7544`, PR-AUC `0.8538`, Brier `0.1454`).
   - **Deployment Engineering Status:** `READY` (SHA-256 checksum, `latency_ms`, PII-free telemetry).
   - **Operational Promotion Status:** `PENDING_EXTERNAL_DATA` (`0 / 200` verified `OBSERVED` outcomes).
5. **LinUCB Contextual Bandit (`ml/artifacts/decision/linucb_sim_state.json`):**
   - **Simulation Status:** `ACTIVE` (`linucb-sim-v2`, `np.linalg.solve`, `alpha=0.35`, `lambda_reg=2.0`, `epsilon=0.05`).
   - **Benchmark (`seeds=42,43,44`):** Deterministic `0.3074 ± 0.0136` vs LinUCB `0.2573 ± 0.0453` vs Random `-0.0818 ± 0.0393` (`0` policy violations). Deterministic policy remains authoritative.
   - **Operational Promotion Status:** `PENDING_EXTERNAL_DATA` (`0 / 100` verified `OBSERVED` pairs).
