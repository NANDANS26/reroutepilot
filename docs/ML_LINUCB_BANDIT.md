# ReRoutePilot — LinUCB Contextual Bandit (`linucb-sim-v2`)

## Architecture & Learning Loop

`Context (DecisionContextV1, 12-dim PII-free) -> Eligible Actions (Deterministic Policy) -> LinUCB UCB Selection -> Simulated Outcome & Reward -> Parameter Update (A_a += x x^T, b_a += r x) -> Persist State`

- **Implementation**: `ml/src/reroutepilot_ml/models/linucb.py` and `ml/src/reroutepilot_ml/simulation/linucb_experiment.py`.
- **Persisted Artifact**: `ml/artifacts/decision/linucb_sim_state.json` (stores `A`, `b`, `sample_count`, `cumulative_reward`, `action_counts`, and last `100` `decision_history` records).
- **Policy Authority**: `get_eligible_actions` enforces `STOP` opt-out, Sunday exclusion, COD-only prepaid switch, and human takeover (`policy_violations = 0`).

## Multi-Seed Benchmark (`seeds = 42, 43, 44`, `1,200` decisions/seed, `alpha = 0.20`, `epsilon = 0.05`)

- **Deterministic Baseline**: `0.3074 ± 0.0136`
- **Random Eligible Baseline**: `-0.0818 ± 0.0393`
- **LinUCB (ε-greedy)**: `0.2844 ± 0.0290` (seed 42: `avg_reward = 0.3087`, `cumulative_reward = 370.4`, `avg_regret = 0.0909`, `effective_sample_size_det = 365.1`).

## Live Simulation Endpoints & Product Integration

- **FastAPI Endpoints**: `GET /bandit/simulate/state`, `POST /bandit/simulate/step`, `POST /bandit/simulate/batch`.
- **Product Integration**: Customer Playground, Testing Lab (`Run Bandit Step` / `Train 25 Episodes`), and AI Intelligence (`Active — Learning in Simulation`).
- **Live Operational Validation**: **Not established** (`0` verified operational decision/reward pairs; autonomous execution disabled).
