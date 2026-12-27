"""Conservative multilingual text normalization and PII masking utilities."""

import re
import unicodedata
from typing import Literal

PHONE_REGEX = re.compile(r"(?:\+91[\s-]?)?[6-9]\d{9}\b")
EMAIL_REGEX = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
WHITESPACE_REGEX = re.compile(r"\s+")


def mask_pii(text: str) -> str:
    """Redact phone numbers and emails before logging or feature inspection."""
    masked = PHONE_REGEX.sub("[PHONE]", text)
    masked = EMAIL_REGEX.sub("[EMAIL]", masked)
    return masked


def normalize_multilingual_text(text: str) -> str:
    """
    Conservative normalization that preserves Devanagari, Tamil, Roman/Hinglish,
    digits (pincodes/house numbers), and negation tokens.
    """
    normalized = unicodedata.normalize("NFKC", text).strip()
    normalized = WHITESPACE_REGEX.sub(" ", normalized)
    return normalized.lower()


def detect_script_hint(text: str) -> Literal["EN", "HI", "HINGLISH", "TA", "UNKNOWN"]:
    """Heuristic script detector for telemetry only (never overrides model)."""
    if not text.strip():
        return "UNKNOWN"
    if re.search(r"[\u0B80-\u0BFF]", text):
        return "TA"
    if re.search(r"[\u0900-\u097F]", text):
        return "HI"
    if re.search(
        r"\b(haan|nahi|kal|parso|aaj|subah|shaam|dopahar|chahiye|karo|bhejo|theek|sahi|pata|paisa|wapas)\b",
        text,
        re.IGNORECASE,
    ):
        return "HINGLISH"
    return "EN"
