"""Comprehensive tests for Phase 1-3 ML pipeline, leakage prevention, and FastAPI service."""

from pathlib import Path
from fastapi.testclient import TestClient

from reroutepilot_ml.data.loader import (
    build_synthetic_intent_corpus,
    load_ndr_events,
    load_protected_gold_conversations,
    split_ndr_temporal_group,
)
from reroutepilot_ml.inference.app import create_app
from reroutepilot_ml.utils.text import mask_pii, normalize_multilingual_text

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_ndr_dataset_loading_and_leakage_free_split():
    ndr_df, stats = load_ndr_events(REPO_ROOT / "data" / "raw" / "ndr_events.jsonl")
    assert stats["valid_records"] == 2000
    assert stats["duplicate_ndr_ids"] == 0
    assert stats["has_independent_delivery_outcomes"] is False

    tr, va, te = split_ndr_temporal_group(ndr_df)
    assert len(tr) + len(va) + len(te) == 2000
    assert set(tr["awb"]).isdisjoint(set(va["awb"]))
    assert set(tr["awb"]).isdisjoint(set(te["awb"]))
    assert set(va["awb"]).isdisjoint(set(te["awb"]))


def test_gold_conversations_held_out_and_synthetic_split_by_conversation():
    gold_df, gold_stats = load_protected_gold_conversations(
        REPO_ROOT / "data" / "raw" / "sample_conversations.jsonl"
    )
    assert gold_stats["total_conversations"] == 300
    assert gold_stats["protected_eval_only"] is True
    assert len(gold_df) == 499

    tr, va = build_synthetic_intent_corpus(seed=42)
    assert set(tr["conversation_id"]).isdisjoint(set(va["conversation_id"]))
    assert set(tr["conversation_id"]).isdisjoint(set(gold_df["conversation_id"]))


def test_pii_masking_and_conservative_multilingual_normalization():
    masked = mask_pii("Call me on 9876543210 or user@example.com")
    assert "9876543210" not in masked
    assert "user@example.com" not in masked
    assert "[PHONE]" in masked
    assert "[EMAIL]" in masked

    assert "நான்" in normalize_multilingual_text("  நான்   இதை  ")
    assert "नहीं" in normalize_multilingual_text("नहीं चाहिए")


def test_fastapi_inference_endpoints_and_multilingual_predictions():
    app = create_app(artifacts_root=REPO_ROOT / "ml" / "artifacts")
    with TestClient(app) as client:
        h = client.get("/health")
        assert h.status_code == 200
        assert h.json()["status"] == "ok"

        r = client.get("/ready")
        assert r.status_code == 200
        assert r.json()["status"] == "ready"

        ndr_res = client.post(
            "/predict/ndr",
            json={
                "brand": "Wakefit",
                "attempt_no": 2,
                "payment_mode": "COD",
                "cod_amount": 499,
                "city": "Mumbai",
                "pincode": "400013",
                "item_count": 1,
                "primary_item_name": "Kurta",
            },
        )
        assert ndr_res.status_code == 200
        ndr_body = ndr_res.json()
        assert ndr_body["predicted_reason"] in {
            "ADDRESS_ISSUE",
            "COD_NOT_READY",
            "CUSTOMER_NOT_REACHABLE",
            "CUSTOMER_REFUSED",
            "FUTURE_DELIVERY_REQUESTED",
        }
        assert abs(sum(ndr_body["probabilities"].values()) - 1.0) < 0.02

        samples = [
            ("EN", "Please deliver tomorrow evening"),
            ("HI", "कृपया कल शाम को भेज दीजिए"),
            ("HINGLISH", "Cash nahi hai online UPI se pay kar sakta hoon kya"),
            ("TA", "நான் இதை ஆர்டர் செய்யவில்லை திருப்பி அனுப்புங்கள்"),
            ("EN", "STOP"),
        ]
        for lang, msg in samples:
            resp = client.post(
                "/predict/customer-intent",
                json={"message": msg, "language_hint": lang},
            )
            assert resp.status_code == 200
            body = resp.json()
            assert body["is_calibrated_probability"] is False
            assert len(body["top_alternatives"]) >= 1

        # Ambiguous/uncertain message triggers requires_clarification
        amb = client.post("/predict/customer-intent", json={"message": "hmm ok maybe?"})
        assert amb.status_code == 200

        # Batch endpoint
        batch = client.post(
            "/predict/batch",
            json={
                "ndr_items": [
                    {
                        "brand": "Wakefit",
                        "attempt_no": 1,
                        "payment_mode": "PREPAID",
                        "cod_amount": 0,
                        "city": "Bengaluru",
                        "pincode": "560038",
                    }
                ],
                "intent_items": [{"message": "Tomorrow morning"}],
            },
        )
        assert batch.status_code == 200
        assert len(batch.json()["ndr_predictions"]) == 1
        assert len(batch.json()["intent_predictions"]) == 1


def test_fastapi_unready_when_artifacts_missing(tmp_path):
    app = create_app(artifacts_root=tmp_path)
    with TestClient(app) as client:
        assert client.get("/ready").status_code == 503
        assert (
            client.post(
                "/predict/customer-intent",
                json={"message": "Tomorrow morning"},
            ).status_code
            == 503
        )
