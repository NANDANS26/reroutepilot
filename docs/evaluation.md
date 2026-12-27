# ReRoutePilot — Evaluation Harness

## 1. Dataset & Architecture

- **Dataset**: `data/raw/sample_conversations.jsonl` (`300` synthetic records: `en: 94`, `hi: 69`, `hinglish: 88`, `ta: 49`; gold actions: `reattempt: 97`, `address_update: 55` incl. `11` `must_reject_pincode`, `prepaid: 31`, `rto: 26`, `no_reply: 21`, `close_politely: 20`, `redirect: 18`, `no_promise: 17`, `opt_out: 15`).
- **Execution**: Runs every case in an isolated `IsolatedEvalCaseStore` through the real `AgentOrchestrator`, `NdrRescueWorkflowEngine`, `OptOutService`, `PolicyService`, `HumanTakeoverService`, `TmsIdempotencyService`, and `TmsReconciliationService` using `EvalFakeTmsClient`.
- **Stage-Aware Intermediate Scoring**: `isTmsWriteExpectedAtStage()` distinguishes final expected actions from valid intermediate confirmation states (`AWAITING_RTO_CONFIRMATION` for single-turn unconfirmed RTO refusals), ensuring unconfirmed RTOs are never executed prematurely.

## 2. Verified Results

- **300-Case Deterministic Mock (`executionMode: "deterministic_mock"`)**: `300/300` (`100%`) across `EN` (`94/94`), `HI` (`69/69`), `HINGLISH` (`88/88`), `TA` (`49/49`); `0` safety violations; `9/9` TMS reliability scenarios passed. *(This is deterministic mock performance, not live Gemini AI accuracy.)*
- **5-Case Live Gemini Smoke Test (`gemini-3.5-flash-lite` + `AGENT_OUTPUT_GEMINI_SCHEMA`)**: `4/5` (`80%`), `0` safety violations, `0` fallbacks, `7` LLM requests, `8,689` input tokens, `2,460` output tokens, measured cost `$0.008757` (`$0.30/1M` in, `$2.50/1M` out).
  - **Known `CONV004` Live Mismatch**: `CONV004` (`["I never ordered this. Cancel it.", "Yes, correct"]`, gold `rto`) was classified by `gemini-3.5-flash-lite` on Turn 1 as `CLOSE_POLITELY`, closing the conversation before Turn 2.
- **Full 300-Case Live Gemini Run**: **Not executed** (estimated `~484` requests, `~601k` input / `~170k` output tokens, `~$0.61–$0.67 USD` on paid tier).
