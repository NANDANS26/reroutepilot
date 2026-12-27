# ReRoutePilot ML — Data Readiness Assessment

## 1. NDR Intelligence Readiness
- **Ready for structured baseline modeling**: Yes, with caveats.
- **Splits**: Temporal + AWB-group split (`train=1400`, `val=300`, `test=300`, 0 AWB overlap).
- **Limitation**: Target is TMS-assigned `reason_code` (not verified physical delivery outcome), and `courier_remark` must be excluded to avoid template leakage.

## 2. Customer Understanding Readiness
- **Protected gold set**: Held out completely (`499` messages across `300` conversations).
- **Training/Validation corpus**: Deterministic synthetic multilingual corpus (`train=133`, `val=45`), split by `conversation_id`.
- **Limitation**: Because no separate real-world unlabelled/labelled customer chat log exists outside the protected 300-case gold benchmark, Phase 3 models are trained on synthetic multilingual utterances and evaluated on both `val` and the untouched 300-case `gold_eval` set.
