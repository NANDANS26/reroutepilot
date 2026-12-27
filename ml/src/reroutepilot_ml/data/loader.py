"""Reproducible dataset loading, validation, leakage-free splitting, and provenance."""

from __future__ import annotations

import hashlib
import json
import random
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

import pandas as pd
from sklearn.model_selection import GroupShuffleSplit

from reroutepilot_ml.utils.text import mask_pii, normalize_multilingual_text

ALLOWED_NDR_REASONS = {
    "ADDRESS_ISSUE",
    "COD_NOT_READY",
    "CUSTOMER_NOT_REACHABLE",
    "CUSTOMER_REFUSED",
    "FUTURE_DELIVERY_REQUESTED",
}

GOLD_ACTION_TO_INTENT: Dict[str, str] = {
    "reattempt": "REQUEST_REATTEMPT",
    "address_update": "ADDRESS_UPDATE",
    "prepaid": "REQUEST_PREPAID",
    "rto": "REFUSAL",
    "opt_out": "OPT_OUT",
    "no_promise": "ASK_CLARIFICATION",
    "redirect": "OTHER",
    "close_politely": "OTHER",
    # no_reply has 0 customer turns, so no customer-message intent applies
}


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return f"sha256:{h.hexdigest()[:16]}"


def load_ndr_events(path: Path) -> Tuple[pd.DataFrame, Dict[str, Any]]:
    """Load and validate raw NDR JSONL without mutating source files."""
    if not path.exists():
        raise FileNotFoundError(f"NDR dataset not found: {path}")

    rows: List[Dict[str, Any]] = []
    seen_ndr_ids = set()
    duplicate_ndr_ids = 0
    invalid_rows = 0
    missing_counts: Dict[str, int] = {
        "courier_remark": 0,
        "cod_amount": 0,
        "preferred_language": 0,
        "pincode": 0,
    }

    with path.open("r", encoding="utf-8") as f:
        for line_no, raw_line in enumerate(f, start=1):
            line = raw_line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                invalid_rows += 1
                continue

            ndr_id = rec.get("ndr_id")
            awb = rec.get("awb")
            reason = rec.get("reason_code")
            if not ndr_id or not awb or reason not in ALLOWED_NDR_REASONS:
                invalid_rows += 1
                continue

            if ndr_id in seen_ndr_ids:
                duplicate_ndr_ids += 1
                continue
            seen_ndr_ids.add(ndr_id)

            cust = rec.get("customer") or {}
            addr = rec.get("address") or {}
            items = rec.get("items") or []

            if not rec.get("courier_remark"):
                missing_counts["courier_remark"] += 1
            if rec.get("cod_amount") is None:
                missing_counts["cod_amount"] += 1
            if cust.get("preferred_language") is None:
                missing_counts["preferred_language"] += 1
            if not addr.get("pincode"):
                missing_counts["pincode"] += 1

            attempted_dt = pd.to_datetime(rec.get("attempted_at"), utc=True, errors="coerce")
            if pd.isna(attempted_dt):
                invalid_rows += 1
                continue

            # Convert to IST (+05:30) for delivery-attempt time features
            attempted_ist = attempted_dt.tz_convert("Asia/Kolkata")
            rows.append(
                {
                    "ndr_id": str(ndr_id),
                    "awb": str(awb),
                    "brand": str(rec.get("brand") or "Unknown"),
                    "reason_code": str(reason),
                    "courier_remark": str(rec.get("courier_remark") or ""),
                    "attempt_no": int(rec.get("attempt_no") or 1),
                    "attempted_at": attempted_dt.isoformat(),
                    "attempted_hour_ist": int(attempted_ist.hour),
                    "attempted_dow_ist": int(attempted_ist.dayofweek),
                    "payment_mode": str(rec.get("payment_mode") or "COD"),
                    "cod_amount": float(rec.get("cod_amount") or 0.0),
                    "city": str(addr.get("city") or "Unknown"),
                    "pincode": str(addr.get("pincode") or "000000"),
                    "pincode_prefix2": str(addr.get("pincode") or "000000")[:2],
                    "item_count": len(items) if isinstance(items, list) and len(items) > 0 else 1,
                    "primary_item_name": str(items[0].get("name") or "Unknown")
                    if isinstance(items, list) and len(items) > 0
                    else "Unknown",
                }
            )

    df = pd.DataFrame(rows)
    stats: Dict[str, Any] = {
        "dataset_path": str(path),
        "fingerprint": compute_sha256(path),
        "valid_records": len(df),
        "unique_awbs": int(df["awb"].nunique()) if len(df) else 0,
        "duplicate_ndr_ids": duplicate_ndr_ids,
        "invalid_records": invalid_rows,
        "missing_fields": missing_counts,
        "reason_distribution": df["reason_code"].value_counts().to_dict() if len(df) else {},
        "payment_mode_distribution": df["payment_mode"].value_counts().to_dict() if len(df) else {},
        "has_independent_delivery_outcomes": False,
    }
    return df, stats


def split_ndr_temporal_group(
    df: pd.DataFrame, train_frac: float = 0.70, val_frac: float = 0.15
) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    Temporal + AWB-group split:
    Sort unique AWBs by their earliest attempted_at timestamp so all events for a shipment
    stay in the same partition and future events are evaluated on held-out time windows.
    """
    ordered = df.sort_values("attempted_at").reset_index(drop=True)
    awb_order = ordered.groupby("awb", sort=False)["attempted_at"].min().sort_values().index.tolist()
    n = len(awb_order)
    train_end = int(n * train_frac)
    val_end = int(n * (train_frac + val_frac))

    train_awbs = set(awb_order[:train_end])
    val_awbs = set(awb_order[train_end:val_end])
    test_awbs = set(awb_order[val_end:])

    return (
        ordered[ordered["awb"].isin(train_awbs)].reset_index(drop=True),
        ordered[ordered["awb"].isin(val_awbs)].reset_index(drop=True),
        ordered[ordered["awb"].isin(test_awbs)].reset_index(drop=True),
    )


def load_protected_gold_conversations(path: Path) -> Tuple[pd.DataFrame, Dict[str, Any]]:
    """
    Load the protected 300-conversation gold benchmark for EVALUATION ONLY.
    Never pass this dataframe into any training or hyperparameter tuning pipeline.
    """
    if not path.exists():
        raise FileNotFoundError(f"Gold conversation dataset not found: {path}")

    turn_rows: List[Dict[str, Any]] = []
    conv_count = 0
    zero_turn_count = 0
    lang_counts: Dict[str, int] = {}
    action_counts: Dict[str, int] = {}

    with path.open("r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line:
                continue
            rec = json.loads(line)
            conv_count += 1
            lang = str(rec["language"]).upper()
            action = str(rec["gold"]["action"])
            lang_counts[lang] = lang_counts.get(lang, 0) + 1
            action_counts[action] = action_counts.get(action, 0) + 1

            turns = rec.get("customer_turns") or []
            if len(turns) == 0:
                zero_turn_count += 1
                continue

            mapped_intent = GOLD_ACTION_TO_INTENT.get(action)
            for idx, msg in enumerate(turns):
                # Turn 2+ positive confirmations ("Yes, correct", "Haan sahi hai", "ஆம், சரி")
                # map to CONFIRMATION rather than the final workflow action.
                is_confirm_turn = idx > 0 and any(
                    tok in msg.lower()
                    for tok in ["yes", "correct", "haan", "sahi", "हाँ", "सही", "ஆம்", "சரி", "ok"]
                )
                turn_intent = "CONFIRMATION" if is_confirm_turn else (mapped_intent or "OTHER")
                turn_rows.append(
                    {
                        "conversation_id": rec["conversation_id"],
                        "turn_index": idx,
                        "language": lang,
                        "reason_code": rec["reason_code"],
                        "gold_action": action,
                        "intent": turn_intent,
                        "text_raw": mask_pii(msg),
                        "text_norm": normalize_multilingual_text(mask_pii(msg)),
                    }
                )

    df = pd.DataFrame(turn_rows)
    stats: Dict[str, Any] = {
        "dataset_path": str(path),
        "fingerprint": compute_sha256(path),
        "total_conversations": conv_count,
        "zero_turn_conversations": zero_turn_count,
        "total_customer_messages": len(df),
        "language_distribution_conversations": lang_counts,
        "gold_action_distribution": action_counts,
        "intent_distribution_messages": df["intent"].value_counts().to_dict() if len(df) else {},
        "protected_eval_only": True,
    }
    return df, stats


def build_synthetic_intent_corpus(seed: int = 42) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """
    Build a deterministic, reproducible multilingual training/validation corpus
    completely independent of the protected 300-conversation gold evaluation set.
    Uses diverse sentence structures (no suffix-only augmentation) and splits
    strictly by template_group_id so train and val share zero base templates.
    """
    rng = random.Random(seed)

    templates: Dict[str, Dict[str, List[str]]] = {
        "REQUEST_REATTEMPT": {
            "EN": [
                "Please deliver tomorrow morning",
                "Can you send it tomorrow evening?",
                "Try again day after tomorrow afternoon",
                "My phone was off, please reattempt tomorrow",
                "Deliver on Friday morning slot please",
                "Please reschedule delivery for tomorrow afternoon",
                "I wasn't home earlier, evening works better tomorrow",
                "Could the rider come back tomorrow after 5pm?",
                "Resend the parcel day after tomorrow in the morning",
                "Sorry missed the call, please attempt delivery tomorrow",
            ],
            "HI": [
                "कृपया कल शाम को भेज दीजिए",
                "परसों सुबह डिलीवरी कर दीजिए",
                "मेरा फोन बंद था, कल दोपहर को फिर से प्रयास करें",
                "कल सुबह डिलीवरी भेज दो",
                "कृपया परसों शाम को आ जाइए",
                "मैं घर पर नहीं था, कल शाम ठीक रहेगा",
                "कल सुबह 10 बजे के बाद दोबारा भेजें",
                "कृपया अगले कार्यदिवस में दोपहर को डिलीवरी करें",
            ],
            "HINGLISH": [
                "Kal shaam ko bhej do bhaiya",
                "Parso subah delivery kar dena",
                "Phone band tha, kal afternoon mein reattempt karo",
                "Kal morning slot mein bhej dijiye",
                "Aaj nahi kal shaam ko le aana",
                "Main ghar pe nahi tha, parso subah chalega",
                "Bhaiya kal dopahar ko aa jana, aaj office mein hoon",
                "Kal evening mein delivery rakh do, woh time sahi rahega",
                "Ghar pe koi nahi tha, parso morning bhej dena",
                "Please kal shaam ko try karna, tab available rahunga",
            ],
            "TA": [
                "நாளை மாலை டெலிவரி செய்யுங்கள்",
                "நாளை மறுநாள் காலை அனுப்புங்கள்",
                "போன் எடுக்கவில்லை, நாளை மதியம் கொண்டு வாருங்கள்",
                "நாளை காலை மீண்டும் முயற்சி செய்யுங்கள்",
                "மறுநாள் மாலை அனுப்பி வையுங்கள்",
                "நான் வீட்டில் இல்லை, நாளை மாலை சரி",
                "நாளை மதியம் மீண்டும் டெலிவரி செய்ய முடியுமா",
            ],
        },
        "ADDRESS_UPDATE": {
            "EN": [
                "My address is wrong, deliver to Flat 401 Green Park pincode 560038",
                "House number missing, new address is 22 MG Road near Metro Station 400001",
                "Please update address to Plot 8 Sector 14 near City Hospital 110016",
                "Landmark is near Reliance Mart, Sector 9, 411021",
                "Deliver to Office 5B Tech Park, Whitefield, 560066",
                "Incorrect pin was entered, change delivery location to 14 Park Street 700016",
                "Rider couldn't find gate, it is behind Apollo Clinic, Block C, 500034",
                "Wrong street listed; drop at House 9, Lane 2, Indiranagar 560038",
            ],
            "HI": [
                "पता गलत है, नया पता मकान नंबर 15 नेहरू नगर मंदिर के पास पिनकोड 110016",
                "कृपया पता बदल दें, फ्लैट 204 शांति अपार्टमेंट बैंक के पास 400021",
                "मेरा मकान नंबर छूट गया था, सेक्टर 7 स्कूल के पास 226010",
                "नया पता प्लॉट 12 मेन रोड पिनकोड 560038",
                "डिलीवरी का पता बदलकर सेक्टर 9 ब्लॉक बी कर दें, पिन 201301",
                "गलत पिनकोड था, सही पता 45 सिविल लाइंस अस्पताल के पास 302001",
            ],
            "HINGLISH": [
                "Address galat hai, naya address Flat 105 Rose Villa, SBI ke paas, pincode 560038",
                "Ghar ka number missing tha, House 19 Lane 3, temple ke paas, pin 411021",
                "Address update karo Sector 12 Block B, metro ke paas, 110016",
                "Mera pata Plot 7 Civil Lines, hospital ke paas, 226010",
                "Location change karna hai, Tower 4 Cyber City, gate 2 ke samne 122002",
                "Pincode galat likha tha, sahi address 88 Nehru Road 400021 hai",
                "Delivery boy ko ghar nahi mila, landmark Shiv Mandir ke piche, 302017",
            ],
            "TA": [
                "முகவரி தவறு, புதிய முகவரி பிளாட் 12 அண்ணா நகர் கோவில் அருகில் பின்கோடு 600020",
                "வீட்டு எண் 8 காமராஜர் சாலை பள்ளி அருகில் பின்கோடு 641012",
                "முகவரி மாற்றவும் எண் 25 காந்தி நகர் வங்கி அருகில் 600001",
                "புதிய முகவரி செக்டர் 4 மெயின் ரோடு பின்கோடு 600040",
                "தவறான பின்கோடு, சரியான முகவரி 19 பாரதி தெரு 620001",
            ],
        },
        "REQUEST_PREPAID": {
            "EN": [
                "I do not have cash, can I pay online via UPI",
                "Please switch COD to prepaid payment link",
                "Can I pay by card or UPI instead of cash",
                "Convert my order to online payment please",
                "No cash at home, send a UPI link so I can pay now",
                "Switch this cash on delivery order to digital payment",
            ],
            "HI": [
                "मेरे पास नकद नहीं है, क्या मैं ऑनलाइन भुगतान कर सकता हूँ",
                "कृपया इसे प्रीपेड में बदल दें, मैं यूपीआई से पेमेंट करूँगा",
                "नकद उपलब्ध नहीं है, ऑनलाइन पेमेंट लिंक भेजें",
                "क्या मैं कार्ड या यूपीआई से पैसे दे सकता हूँ",
                "सीओडी को ऑनलाइन पेमेंट में बदल दीजिए",
            ],
            "HINGLISH": [
                "Cash nahi hai, online UPI se pay kar sakta hoon kya",
                "COD ko prepaid kar do please, main online payment kar dunga",
                "Online payment link bhejo, cash ready nahi hai",
                "UPI ya GPay se payment ho sakti hai kya",
                "Cash chutta nahi hai, prepaid link share kar do",
            ],
            "TA": [
                "என்னிடம் பணம் இல்லை, ஆன்லைனில் செலுத்தலாமா",
                "தயவுசெய்து ப்ரீபெய்டு ஆக மாற்றவும், UPI மூலம் செலுத்துகிறேன்",
                "ஆன்லைன் பேமெண்ட் லிங்க் அனுப்புங்கள்",
                "பணம் கையில் இல்லை, கார்டு அல்லது UPI மூலம் கட்டலாமா",
            ],
        },
        "REFUSAL": {
            "EN": [
                "I never ordered this, please cancel and return it",
                "I do not want this parcel anymore, send it back",
                "Please initiate return to origin, I refuse delivery",
                "Cancel the order, I already bought it elsewhere",
                "Do not attempt again, return this shipment to sender",
            ],
            "HI": [
                "मैंने यह ऑर्डर नहीं किया, इसे वापस ले जाइए",
                "अब मुझे यह सामान नहीं चाहिए, रद्द कर दीजिए",
                "कृपया इसे वापस भेज दें, मैं नहीं लूँगा",
                "यह ऑर्डर कैंसल कर दो, मुझे पार्सल नहीं लेना",
                "मैंने कहीं और से खरीद लिया है, वापस कर दीजिए",
            ],
            "HINGLISH": [
                "Maine order hi nahi kiya, wapas le jao",
                "Ab nahi chahiye parcel, cancel karo aur return kar do",
                "Delivery nahi chahiye, RTO kar dijiye",
                "Order cancel kar do bhai, ab zaroorat nahi hai",
                "Mujhe yeh samaan nahi lena, wapas bhej do",
            ],
            "TA": [
                "நான் இதை ஆர்டர் செய்யவில்லை, திருப்பி அனுப்புங்கள்",
                "எனக்கு இப்போது வேண்டாம், ரத்து செய்யுங்கள்",
                "பார்சல் வேண்டாம், திரும்பப் பெற்றுக் கொள்ளுங்கள்",
                "ஆர்டரை கேன்சல் செய்யுங்கள், நான் வாங்க மாட்டேன்",
            ],
        },
        "OPT_OUT": {
            "EN": [
                "STOP",
                "Stop messaging me",
                "Unsubscribe from alerts",
                "OPT OUT",
                "Please remove my number from automated messages",
                "Do not text me again",
            ],
            "HI": [
                "STOP",
                "मैसेज बंद करो",
                "मुझे अब संदेश मत भेजो",
                "ऑटोमेटेड मैसेज भेजना बंद करें",
                "मेरा नंबर लिस्ट से हटा दें",
            ],
            "HINGLISH": [
                "STOP",
                "Messages band karo",
                "Mujhe aur message mat bhejo",
                "WhatsApp par dobara ping mat karna",
                "Band karo yeh automated alerts",
            ],
            "TA": [
                "STOP",
                "செய்திகளை நிறுத்துங்கள்",
                "எனக்கு இனி மெசேஜ் அனுப்பாதீர்கள்",
                "தானியங்கி செய்திகளை நிறுத்தவும்",
            ],
        },
        "CONFIRMATION": {
            "EN": [
                "Yes, correct",
                "Yes please confirm",
                "Okay confirmed",
                "Sure, go ahead",
                "That looks right, proceed",
                "Confirmed, thank you",
            ],
            "HI": [
                "हाँ, सही है",
                "जी हाँ, कन्फर्म करें",
                "ठीक है, आगे बढ़ें",
                "बिल्कुल सही, कन्फर्म कर दीजिए",
                "हाँ यही कर दीजिए",
            ],
            "HINGLISH": [
                "Haan sahi hai",
                "Ok confirm karo",
                "Theek hai done",
                "Haanji bilkul sahi, aage badho",
                "Ji confirm kar dijiye",
            ],
            "TA": [
                "ஆம், சரி",
                "சரி உறுதிப்படுத்தவும்",
                "ஓகே தொடரவும்",
                "ஆம் சரியானது, உறுதி செய்யுங்கள்",
            ],
        },
        "ASK_CLARIFICATION": {
            "EN": [
                "Give me a discount or I will not accept",
                "Will you waive COD charges or give cashback",
                "I want a refund first before taking delivery",
                "Can I open the box before paying cash?",
                "Why was delivery marked failed when nobody called?",
            ],
            "HI": [
                "अगर छूट दोगे तो लूँगा",
                "क्या मुझे रिफंड या कैशबैक मिलेगा",
                "डिलीवरी चार्ज माफ करो तो लूँगा",
                "बिना कॉल किए डिलीवरी फेल क्यों दिखाई",
                "क्या पैसे देने से पहले पार्सल खोलकर देख सकते हैं",
            ],
            "HINGLISH": [
                "Discount doge toh hi lunga",
                "Cashback ya refund milega kya",
                "Free delivery karo warna cancel",
                "Koi call nahi aaya tha, delivery fail kaise hui",
                "Open box delivery milegi kya payment se pehle",
            ],
            "TA": [
                "தள்ளுபடி கொடுத்தால் வாங்குகிறேன்",
                "பணம் திரும்ப கிடைக்குமா அல்லது சலுகை உண்டா",
                "கட்டணம் தள்ளுபடி செய்தால் மட்டுமே வாங்குவேன்",
                "அழைப்பு வராமல் டெலிவரி தோல்வி என ஏன் காட்டுகிறது",
            ],
        },
        "OTHER": {
            "EN": [
                "What is the cricket score today",
                "You people are useless, stop wasting my time",
                "Can you recommend a good smartphone",
                "Tell me a joke",
                "What is the weather forecast for Mumbai?",
            ],
            "HI": [
                "आज मैच कौन जीता",
                "तुम लोग बेकार हो, परेशान मत करो",
                "आज मौसम कैसा है",
                "कोई अच्छी फिल्म बताओ",
                "सोने का भाव क्या चल रहा है",
            ],
            "HINGLISH": [
                "Aaj match kaun jeeta",
                "Pagal ho kya baar baar message mat karo",
                "Kal weather kaisa rahega",
                "Bakwas band karo apni",
                "Koi badhiya movie suggest karo",
            ],
            "TA": [
                "இன்று மேட்ச் யார் ஜெயித்தார்",
                "நீங்கள் பயனற்றவர்கள், தொல்லை செய்யாதீர்கள்",
                "இன்று வானிலை எப்படி உள்ளது",
                "ஒரு நல்ல படம் பரிந்துரை செய்யுங்கள்",
            ],
        },
    }

    rows: List[Dict[str, Any]] = []
    conv_counter = 0
    for intent, lang_map in templates.items():
        for lang, phrases in lang_map.items():
            for idx, phrase in enumerate(phrases):
                conv_counter += 1
                rows.append(
                    {
                        "conversation_id": f"SYN_CONV_{conv_counter:04d}",
                        "template_group_id": f"{intent}_{lang}_{idx:02d}",
                        "language": lang,
                        "intent": intent,
                        "text_raw": phrase,
                        "text_norm": normalize_multilingual_text(phrase),
                        "source": "synthetic_non_gold_diverse_v2",
                    }
                )

    rng.shuffle(rows)
    df = pd.DataFrame(rows)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=seed)
    train_idx, val_idx = next(splitter.split(df, df["intent"], groups=df["template_group_id"]))
    return df.iloc[train_idx].reset_index(drop=True), df.iloc[val_idx].reset_index(drop=True)
