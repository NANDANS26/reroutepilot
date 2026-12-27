# ReRoutePilot — LinUCB Offline Experiment (`exp-linucb-sim-v2`)

## Setup (`provenance = "SIMULATED"`, `autonomous_execution_enabled = false`)

- **Context**: `DecisionContextV1` (12-dim PII-free vector: `ndr_reason`, `payment_mode`, `attempt_no`, `customer_engaged`, `hour_ist`, `dow_ist`, bias).
- **Eligible Actions**: Enforced via deterministic policy (`get_eligible_actions`: STOP opt-out, Sunday exclusion, COD-only prepaid switch, human takeover).
- **Behavior Policy & Propensity**: Epsilon-greedy over LinUCB UCB scores (`alpha = 0.25`, `epsilon = 0.15`) across seeds `42, 43, 44` (`400` decisions/seed) with paired per-step environmental draws (`step_seed = seed * 100_000 + idx`). Exploration samples uniformly over all `eligible_actions` (including the UCB-best arm), and exact `action_probabilities` summing to `1.0` are logged in `(0, 1]`.
- **IPS & ESS Diagnostics (seed 42)**: `min_propensity = 0.03`, `mean_propensity = 0.7828`, `max_ips_weight_clipped = 20.0`, `effective_sample_size_det = 63.94`, `snips_deterministic_estimate = 0.1890`.

## Multi-Seed Policy Comparison (`mean_avg_reward ± ci95`, `std_dev`)

- **Deterministic Policy**: `0.2846 ± 0.0106` (`std_dev = 0.0094`)
- **Random Eligible Policy**: `-0.0740 ± 0.0422` (`std_dev = 0.0373`)
- **LinUCB (ε-greedy)**: `0.2289 ± 0.0116` (`std_dev = 0.0103`; beats random eligible by `+0.3029` while exploring; deterministic rules remain superior and authoritative in cold-start).
