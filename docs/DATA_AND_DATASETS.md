# ReRoutePilot — Data Sources & Datasets

| Dataset | Origin | Purpose | Approximate Size | Provenance | Counts Toward Operational ML Gate? |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **Pilot-Pack NDR Events** (`ndr_events.jsonl`) | Supplied Dellivery pilot pack | NDR reason classifier training/eval & fixture seeding | `2,000` events | Synthetic / Pilot | **No** (lacks post-action `DELIVERED`/`RTO` outcomes) |
| **Pilot-Pack Conversations** (`sample_conversations.jsonl`) | Supplied Dellivery pilot pack | Held-out 300-case evaluation benchmark & 499 gold customer utterances | `300` conversations (`499` customer turns) | Synthetic / Gold Benchmark | **No** (strictly held out; never used in training) |
| **Synthetic Recovery Dataset** (`ml/data/simulated/recovery_sim_seed42.jsonl`) | `recovery_simulator.py` (`seed=42`) | Recovery Prediction training, validation, calibration & test | `10,500` scenarios (`7,920` terminal `DELIVERED`/`RTO`) | `SIMULATED` | **No** |
| **LaDe Public Research Sample** (`ml/data/public_research/lade_delivery_sample.csv`) | Public last-mile delivery dataset sample | Auxiliary public research analysis | `500` rows | `PUBLIC_RESEARCH` | **No** |
| **Demo & Testing Lab Sessions** | PostgreSQL (`shipments`, `conversations`, `ndr_events`) | Interactive `/demo`, `/playground`, `/chat`, `/ops/testing` | Live DB (`587` shipments at audit) | Synthetic Demo | **No** |
| **Observed Carrier Outcomes** | `TmsOutcomeCollectorService`, `carrier-webhook.routes.ts`, `HistoricalOutcomeImporter` | `recovery_outcome_events`, `recovery_reward_events` | `0` verified `OBSERVED` terminal outcomes currently | `OBSERVED` | **Yes** (`>= 200` outcomes / `>= 100` pairs required) |
