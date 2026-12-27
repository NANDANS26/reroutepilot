# ReRoutePilot — LinUCB Decision Bandit Readiness Report

## Status

**`Not Ready`** (`NOT_READY`) — Shadow logging only; deterministic rules remain authoritative.

## Pipeline & Safety Guarantees

- **Implemented Components**:
  - Context logging, eligible-action filtering, decision logging (`RecoveryDecisionLog` via `PrismaDecisionLogSink`), execution attribution, human override tracking, and reward attribution (`RecoveryRewardEvent`).
  - Deterministic policy guardrails (`OptOutService`, `PolicyService`, Sunday exclusion, date window, pincode & brand action checks) always remain authoritative and cannot be overridden by the bandit.
- **Blocker Reason**: Insufficient verified `(decision, propensity, reward)` pairs exist in PostgreSQL (`Decisions logged: 0, verified reward pairs: 0`) to pass offline propensity evaluation and deployment gating.
- **UI Visibility**: `/ops/intelligence` displays exact counts of decisions logged, verified reward pairs, and the offline evaluation requirement.
