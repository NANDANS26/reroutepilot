# ReRoutePilot — Public Dataset Research (`Cainiao-AI/LaDe`)

## Dataset Summary

- **Source**: `Cainiao-AI/LaDe` (`LaDe-D` `delivery_yt` slice)
- **License**: `apache-2.0` (Hugging Face dataset card) / non-commercial research attribution (`arXiv:2306.10675`)
- **Local Bounded Slice**: `ml/data/public_research/lade_delivery_sample.csv` (`500` rows, `500` valid records, `0` rejected, `0` duplicates)
- **Adapter**: `ml/src/reroutepilot_ml/data/lade_adapter.py` (`provenance = "PUBLIC_RESEARCH"`)

## Schema Compatibility Analysis

- **Available Fields**: `order_id`, `region_id`, `city`, `courier_id`, `lng`, `lat`, `aoi_id`, `aoi_type`, `accept_time`, `delivery_time`, GPS pings, `ds`.
- **Missing Fields for NDR Rescue**: `ndr_reason_code`, `attempt_no`, `payment_mode`, `recovery_action`, `rto_confirmed`, `customer_response`.
- **Compatibility Verdict**: **`compatible_with_ndr_recovery_target: false`**. LaDe records completed delivery durations, not failed NDR attempts or recovery actions. It is evaluated strictly on an isolated non-NDR benchmark (`P(delivery_duration <= 120 min | accept_hour, city, aoi_type)`, `ml/artifacts/research/lade_research_latest.json`: Accuracy `0.8480`, Macro-F1 `0.6294`, ROC-AUC `0.8166`, PR-AUC `0.4611`, Brier `0.1177`) and never mixed with `SIMULATED` or `OBSERVED` NDR labels.
