# ReRoutePilot — AI Agent & Workflow Architecture

## 1. Core Separation of Concerns

- **Gemini (`AgentOrchestrator` + `GeminiLlmProvider`)**: Language detection (`EN`, `HI`, `HINGLISH`, `TA`), intent classification, entity extraction, and polite response drafting.
- **Backend (`NdrRescueWorkflowEngine`)**: All business validation, confirmation gating, policy enforcement, and TMS write-backs. Gemini has **zero** direct access to SQL or TMS APIs.

## 2. Structured Output Contract

- `GeminiLlmProvider` (`gemini-3.5-flash-lite`) enforces `generationConfig.responseMimeType = "application/json"` and `generationConfig.responseSchema = AGENT_OUTPUT_GEMINI_SCHEMA` (`PROMPT_VERSION = "v1.1.0"`).
- Every response is strictly parsed by `agentOutputSchema` (Zod `.strict()`). Invalid JSON, missing fields, or unknown intents trigger a safe fallback (`CLARIFICATION_REQUIRED`, `usedFallback: true`) without mutating state or TMS.

## 3. NDR Workflows & Deterministic Validators

- `CUSTOMER_NOT_REACHABLE` / `FUTURE_DELIVERY_REQUESTED`: Validates IST calendar date (`today` to `+3 days`, rejects Sundays and past/out-of-range dates) and slot (`MORNING`, `AFTERNOON`, `EVENING`), then requires explicit confirmation before `scheduleReattempt`.
- `ADDRESS_ISSUE`: Validates required address fields + 6-digit pincode + live/adapter `checkPincode` serviceability before requesting confirmation for `updateAddress`.
- `COD_NOT_READY`: Checks `BrandConfig.allowedActions` for `SWITCH_PAYMENT_MODE` and requires explicit confirmation before `switchPaymentMode` (never claims payment is completed).
- `CUSTOMER_REFUSED`: Requires explicit confirmation before `confirmRto`; never triggers RTO on ambiguous messages.
- `OTHER`: Safe clarification or human escalation without guessing actions.
