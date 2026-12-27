# ML Architecture (`reroutepilot_ml`)

## 1. Design Principles
- **CPU-first & 4 GB RAM safe**: Uses `scikit-learn`, `pandas`, `numpy`, `joblib`, and `FastAPI` (`< 1 MB` model artifacts, single-threaded training `n_jobs=1`, no PyTorch or transformers).
- **Strict Separation from Authority**:
  - NDR predictions **enrich** `OpsShipmentDetail.mlNdrPrediction` and never overwrite TMS `reasonCode`.
  - Customer intent predictions **inform** `AgentOrchestrator` metadata (wired through both the primary chat/workflow path and `DemoChatSessionService` in `server.ts`) and never bypass `STOP` opt-out, Zod validation, confirmation gates, or TMS idempotency.
  - Recovery prediction (Phase 4), LinUCB decision shadow recommendations (Phase 5), and deterministic scheduling feasibility (Phase 6) remain strictly advisory and fail-safe (`NOT_READY` / `DETERMINISTIC_PREFERENCE_ONLY` when verified outcome/capacity data is absent).
- **Zero Gold Leakage**: The 300-conversation gold benchmark (`data/raw/sample_conversations.jsonl`) is strictly `EVALUATION_ONLY_NEVER_TRAIN`. Synthetic dev splits use `GroupShuffleSplit` by `template_group_id` so base phrases never leak across train and validation.

## 2. Inference Flow
`Node.js Backend (MlClient, 1500ms timeout)` -> `HTTP POST /predict/ndr | /predict/customer-intent | /predict/recovery | /recommend/decision | /schedule/recommend` & `GET /diagnostics/readiness` -> `FastAPI (artifacts loaded once at startup)` -> `Fail-safe null/NOT_READY fallback in Node.js if ML service is unavailable`.
