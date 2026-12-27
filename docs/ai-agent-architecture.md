# AI Agent Orchestrator & Multilingual Intelligence

This document describes the Phase 05 AI orchestration layer implemented under [`apps/backend/src/modules/agent/`](../apps/backend/src/modules/agent/).

## 1. Core Architectural Principle

**LLM = language understanding and response drafting.**  
**Backend = validation, policy enforcement, state transitions, and TMS execution.**

Gemini never receives tool/SQL/HTTP write authority and never executes TMS mutations. All structured outputs are validated against a strict Zod schema and checked by deterministic safety guards before any downstream action.

## 2. Gemini Integration (`gemini.provider.ts`)

- Uses the Gemini REST API (`generateContent` with `responseMimeType: "application/json"`) via Node's built-in `fetch` and `AbortController` behind the replaceable `LlmProvider` interface (no LangChain, LangGraph, or vector DBs).
- Configured via `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`), `GEMINI_TIMEOUT_MS`, and `GEMINI_MAX_RETRIES`.
- Retries transient `429`, `5xx`, timeouts, and network errors; never retries `400`/`401`/`403` auth/client errors.
- Captures latency (`latencyMs`) and token usage (`promptTokens`, `completionTokens`, `totalTokens`) without ever logging API keys.

## 3. Multilingual Support

Supports **English (`EN`)**, **Hindi (`HI`, Devanagari)**, **Hinglish (`HINGLISH`, Roman script)**, and **Tamil (`TA`, Tamil script)**, including code-switching. Language is detected from the customer's actual message rather than relying solely on Unicode ranges or shipment metadata.

## 4. Intent Taxonomy & Structured Output (`agent.schema.ts`)

Strict `.strict()` Zod schema validates every LLM response:
- **17 Intents:** `GREETING`, `REATTEMPT_REQUEST`, `DATE_SELECTION`, `SLOT_SELECTION`, `ADDRESS_UPDATE`, `LANDMARK_PROVIDED`, `PINCODE_PROVIDED`, `PREPAID_REQUEST`, `DELIVERY_REFUSAL`, `CUSTOMER_QUESTION`, `CLARIFICATION_REQUIRED`, `OPT_OUT`, `ABUSIVE_MESSAGE`, `OFF_TOPIC`, `CONFIRMATION`, `CANCELLATION`, `UNKNOWN`.
- **Entities:** `requestedDateExpression`, `requestedDateIso`, `requestedSlot`, `dateConfirmation`, `addressLine1`, `landmark`, `city`, `pincode`, `addressAppearsIncomplete`, `isCorrectingAddress`, `wantsPrepaid`, `askingAboutCod`, `prepaidConfirmed`, `customerConfirmation`.
- **Safety & Routing:** `clarificationRequired`, `clarificationReason`, `suggestedResponse`, `suggestedNextStep`, `safetyFlags`, `reasoning`.

## 5. Conversation Context & Privacy (`agent.context.ts`)

- Bounds history to the most recent 8 turns (`MAX_RECENT_MESSAGES = 8`, max 500 chars/message).
- Separates `confirmedState` from unconfirmed extractions.
- Masks phone-like digit sequences, email addresses, and Bearer/secret patterns (`maskSensitivePatterns`) before constructing diagnostic logs or minimized prompt metadata.
- Note: Masking reduces accidental PII exposure but does not claim cryptographic anonymization.

## 6. Prompts & Prompt-Injection Defense (`prompts/`)

- Versioned (`PROMPT_VERSION = "v1.0.0"`) templates split into `system.prompt.ts`, `ndr.prompt.ts` (reason-specific guidance for all `NdrReasonCode` values), and `builder.ts`.
- Customer text is wrapped in explicit untrusted delimiters (`<<<BEGIN_UNTRUSTED_CUSTOMER_MESSAGE>>> ... <<<END_UNTRUSTED_CUSTOMER_MESSAGE>>>`) and instruction rules explicitly forbid revealing system prompts or secrets.

## 7. Safety Boundaries & Fallbacks (`agent.safety.ts`)

- **Deterministic `STOP` pre-check:** Matches `STOP`, `unsubscribe`, `opt out`, `mat bhejo`, `band karo`, etc. before calling Gemini so opt-outs never depend solely on LLM availability. *(Full opt-out persistence and suppression is completed in Phase 07.)*
- **Post-generation guards:** Blocks unauthorized refund/discount promises, premature TMS-completion claims (e.g., *"has been rescheduled successfully"*), and secret/prompt leaks.
- **Conservative fallbacks:** Low confidence (`< AI_CONFIDENCE_THRESHOLD`), invalid JSON/schema errors, or Gemini provider failures produce a safe localized clarification/acknowledgment fallback in the customer's language.

## 8. Brand Configuration (`agent.brandConfig.ts`)

Resolves and validates `BrandConfig` with safe defaults (`helpful_concise`, all 4 languages, all 5 actions, `maxReminders: 1`), enforcing `brandId` isolation and flagging responses outside a brand's `supportedLanguages`.

## 9. Known Limitations

- Automated tests in [`apps/backend/tests/agent.test.ts`](../apps/backend/tests/agent.test.ts) use mocked `LlmProvider` / mocked `fetch` responses; live Gemini API calls were not run because `GEMINI_API_KEY` is not configured in `.env`.
- Deterministic IST date validation, pincode serviceability checks, and TMS write-back execution belong to Phase 06.
