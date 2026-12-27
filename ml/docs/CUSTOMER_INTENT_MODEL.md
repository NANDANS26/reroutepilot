# Phase 3 & 3.5 — Customer Understanding Intent Model

## 1. Purpose & Gemini Separation
Classifies customer messages into 8 actionable intents across `EN`, `HI`, `HINGLISH`, and `TA` on CPU (< 1 MB artifact). Gemini remains responsible for natural-language generation, and backend validators/workflow rules own all TMS writes.

## 2. Training Command
```powershell
ml\.venv\Scripts\python.exe ml/scripts/prepare_data.py
ml\.venv\Scripts\python.exe ml/scripts/train_intent.py
```

## 3. Phase 3.5 Dataset & Split Hardening
- Replaced suffix-only synthetic augmentation with diverse sentence structures, varied vocabulary, and natural Hinglish slot-agreement phrasing (`synthetic_non_gold_diverse_v2`: `133` train / `45` val).
- Grouped splits by `template_group_id` via `GroupShuffleSplit(test_size=0.25)` so zero base phrases leak between train and validation.
- The 300-conversation gold benchmark (`499` customer messages in `data/raw/sample_conversations.jsonl`) remains strictly untouched during training, feature selection, model selection, and calibration.

## 4. Model Comparison (Selected on Dev `val_synthetic`; Frozen `gold_protected_eval`)
*(Selected by `val_synthetic` macro-F1 without peeking at gold: `subword_ngram_sgd`.)*

| Model | Val Acc (`N=45`) | Val Macro-F1 | Gold Acc (`N=499`) | Gold Macro-F1 | Train Time | Infer (ms/msg) |
| --- | --- | --- | --- | --- | --- | --- |
| `subword_ngram_sgd` (`char_wb 3-6`, `log_loss`) **[selected]** | **0.7778** | **0.7502** | 0.8437 | 0.9183 | 0.0489s | 0.0556 |
| `tfidf_char_logreg` (`char_wb 2-5`, `C=3.0`) | 0.7556 | 0.7155 | 0.8457 | 0.9207 | 0.2563s | 0.0693 |
| `tfidf_word_char_logreg` (`FeatureUnion`) | 0.7333 | 0.7160 | 0.9840 | 0.9758 | 0.1866s | 0.3817 |

### Per-Language Evaluation (`subword_ngram_sgd`, Artifact `635.5 KB`)
- **Dev `val_synthetic` (`N=45`)**: `EN` (`13`): `0.8462` acc / `0.7071` macro-F1; `HI` (`13`): `0.8462` / `0.7524`; `HINGLISH` (`10`): `0.7000` / `0.5952`; `TA` (`9`): `0.6667` / `0.6389`.
- **Frozen `gold_protected_eval` (`N=499`)**: `EN` (`161`): `0.5652` acc / `0.7996` macro-F1; `HI` (`104`): `1.0000` / `1.0000`; `HINGLISH` (`154`): `0.9481` / `0.9499`; `TA` (`80`): `1.0000` / `1.0000`.
- **Limitation**: `gold_protected_eval` consists of synthetic pilot-pack conversations; additionally, the small `133`-row diverse training set does not cover every English phrasing variation in gold (`EN` gold accuracy `0.5652`), which demonstrates why dev-selected models must not be presented as production-ready without real labelled chat logs.
- **Hinglish Disambiguation**: `"Main ghar pe nahi tha, parso subah theek hai"` (`HINGLISH`) now predicts `REQUEST_REATTEMPT` (`0.5139` raw score) instead of `CONFIRMATION`.

## 5. Uncertainty & Probability Calibration (`N=45` `val_synthetic`)
Evaluated `raw`, `sigmoid_cv3`, and `isotonic_cv3` on `val_synthetic` (`45` samples, 5 reliability bins):
- `raw`: multiclass Brier `0.3325`, ECE `0.1409`
- `sigmoid_cv3`: multiclass Brier `0.4181`, ECE `0.2614`
- `isotonic_cv3`: multiclass Brier `0.3877`, ECE `0.1734`

Because `N=45` is too small for reliable post-hoc calibration (and both CV calibrators degraded Brier/ECE), raw model scores are retained with `is_calibrated_probability: false`. Scores below `0.45` or predictions in `ASK_CLARIFICATION`/`OTHER` set `requires_clarification = true`.
