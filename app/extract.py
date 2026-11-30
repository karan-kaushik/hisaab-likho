"""Field extraction: a messy voice transcript -> one structured entry.

The language model's ONLY job here is to read a short, code-mixed transcript
(Hindi / Marathi / Gujarati / English, straight from browser speech
recognition) and return JSON with the fields it can find. It never does
arithmetic, totals, or balances — Python owns all of that.

We talk to Sarvam's ``sarvam-105b`` through the OpenAI Python SDK pointed at
``https://api.sarvam.ai/v1``. The model may wrap its JSON in reasoning text, so
we slice out the JSON object before validating, and we retry once if the first
answer doesn't validate. With no key the whole thing degrades gracefully: the
UI falls back to sample buttons instead of crashing.
"""

from __future__ import annotations

import calendar
import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field, ValidationError, field_validator

from app.stt import sarvam_api_key

SARVAM_BASE_URL = "https://api.sarvam.ai/v1"
EXTRACT_MODEL = "sarvam-105b"


# ---------------------------------------------------------------------------
# Intent models — exactly the three shapes the app understands.
#
# Everything is optional/defaulted: transcripts are messy and the model will
# often miss a field. The confirm screen lets the user fill in the gaps.
# ---------------------------------------------------------------------------

def _norm_mode(value: Optional[str]) -> Optional[str]:
    """Normalise a spoken payment mode to one of cash | upi | bank | card."""
    if not value:
        return None
    s = str(value).strip().lower()
    if any(w in s for w in ("upi", "gpay", "google pay", "phonepe", "paytm", "qr")):
        return "upi"
    if any(w in s for w in ("bank", "neft", "imps", "rtgs", "transfer", "account")):
        return "bank"
    if "card" in s:
        return "card"
    if any(w in s for w in ("cash", "nakad", "nagad", "rokda", "rokad")):
        return "cash"
    return s


def _norm_category(value: Optional[str]) -> str:
    """Normalise a spoken expense category to one of labor | delivery | other."""
    if not value:
        return "other"
    s = str(value).strip().lower()
    # Labour: helpers, workers, wages ("mazdoori", "majuri", "pagaar").
    if any(w in s for w in (
        "labor", "labour", "helper", "worker", "mazdoor", "mazdoori",
        "majuri", "majoor", "pagaar", "pagar", "kaamgaar", "kaarigar", "staff", "wage",
    )):
        return "labor"
    # Delivery: couriers, transport, petrol, auto/van hire.
    if any(w in s for w in (
        "delivery", "deliver", "courier", "transport", "petrol", "diesel",
        "auto", "van", "tempo", "bhada", "bhaada", "gaadi", "shipping",
    )):
        return "delivery"
    return "other"


class NewOrder(BaseModel):
    """A customer ordering one product (hampers, boxes, etc.)."""

    intent: Literal["order"] = "order"
    customer: Optional[str] = None
    product: Optional[str] = None
    quantity: int = 1
    customizations_add: list[str] = Field(default_factory=list)
    customizations_remove: list[str] = Field(default_factory=list)
    unit_price: Optional[float] = None
    advance: float = 0.0
    payment_mode: Optional[str] = None
    delivery: Optional[str] = None        # raw spoken phrase, e.g. "kal tak"
    delivery_date: Optional[date] = None  # resolved in Python (never by the LLM)

    @field_validator("payment_mode")
    @classmethod
    def _mode(cls, v):
        return _norm_mode(v)

    @field_validator("quantity", mode="before")
    @classmethod
    def _qty(cls, v):
        return _coerce_int(v, default=1)

    @field_validator("unit_price", "advance", mode="before")
    @classmethod
    def _money(cls, v):
        return _coerce_float(v)


class PaymentEntry(BaseModel):
    """Money received from, or paid to, a customer."""

    intent: Literal["payment"] = "payment"
    customer: Optional[str] = None
    amount: float = 0.0
    direction: Literal["in", "out"] = "in"
    mode: Optional[str] = None

    @field_validator("mode")
    @classmethod
    def _mode(cls, v):
        return _norm_mode(v)

    @field_validator("amount", mode="before")
    @classmethod
    def _amt(cls, v):
        return _coerce_float(v) or 0.0

    @field_validator("direction", mode="before")
    @classmethod
    def _dir(cls, v):
        s = str(v or "in").strip().lower()
        if any(w in s for w in ("out", "diya", "diye", "paid", "gaya", "gaye", "kharch")):
            return "out"
        return "in"


class PurchaseEntry(BaseModel):
    """Stock / raw-material bought for the business."""

    intent: Literal["purchase"] = "purchase"
    item: Optional[str] = None
    quantity: float = 1.0
    unit: Optional[str] = None
    cost: float = 0.0

    @field_validator("cost", "quantity", mode="before")
    @classmethod
    def _num(cls, v):
        return _coerce_float(v)


class ExpenseEntry(BaseModel):
    """A running business cost — labour, delivery, or other (not raw material)."""

    intent: Literal["expense"] = "expense"
    amount: float = 0.0
    category: Literal["labor", "delivery", "other"] = "other"
    mode: Optional[str] = None
    note: Optional[str] = None

    @field_validator("amount", mode="before")
    @classmethod
    def _amt(cls, v):
        return _coerce_float(v) or 0.0

    @field_validator("mode")
    @classmethod
    def _mode(cls, v):
        return _norm_mode(v)

    @field_validator("category", mode="before")
    @classmethod
    def _cat(cls, v):
        return _norm_category(v)


Entry = Union[NewOrder, PaymentEntry, PurchaseEntry, ExpenseEntry]


# ---------------------------------------------------------------------------
# Small, forgiving coercers — the model sometimes returns "2,000" or "₹500".
# ---------------------------------------------------------------------------

def _coerce_float(v):
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"[^\d.\-]", "", str(v))
    try:
        return float(s) if s not in ("", "-", ".") else None
    except ValueError:
        return None


def _coerce_int(v, default=1):
    f = _coerce_float(v)
    return int(f) if f is not None else default


# ---------------------------------------------------------------------------
# Delivery-date resolution — the LLM gives us the phrase, Python gives the date.
# ---------------------------------------------------------------------------

_WEEKDAYS = {
    "somvaar": 0, "somwar": 0, "monday": 0, "sombar": 0,
    "mangalvaar": 1, "mangalwar": 1, "tuesday": 1,
    "budhvaar": 2, "budhwar": 2, "wednesday": 2,
    "guruvaar": 3, "guruwar": 3, "thursday": 3, "brihaspativaar": 3,
    "shukravaar": 4, "shukrawar": 4, "friday": 4,
    "shanivaar": 5, "shaniwar": 5, "saturday": 5,
    "ravivaar": 6, "raviwar": 6, "sunday": 6, "itwaar": 6, "itwar": 6,
}


def parse_delivery(phrase: Optional[str], today: Optional[date] = None) -> Optional[date]:
    """Turn a spoken delivery phrase into a real date.

    Handles: aaj / kal / parso, weekday names (Hindi + English, next
    occurrence), "25 tareekh" / "25th" (this month, or next if it's passed),
    and plain ISO dates. Returns None when nothing matches.
    """
    if not phrase:
        return None
    today = today or datetime.now(timezone.utc).date()
    s = str(phrase).strip().lower()

    iso = re.search(r"\d{4}-\d{2}-\d{2}", s)
    if iso:
        try:
            return date.fromisoformat(iso.group())
        except ValueError:
            pass

    if "aaj" in s or "today" in s:
        return today
    if "parso" in s or "parson" in s or "parva" in s:
        return today + timedelta(days=2)
    if "kal" in s or "tomorrow" in s or "kaal" in s or "udya" in s:
        return today + timedelta(days=1)

    for name, wd in _WEEKDAYS.items():
        if name in s:
            diff = (wd - today.weekday()) % 7
            diff = diff or 7  # "Saturday ko" means the next Saturday, not today
            return today + timedelta(days=diff)

    # "25 tareekh", "25 tarikh", "25th", "5 ko"
    m = re.search(r"(\d{1,2})\s*(tareekh|tarikh|tarik|tareek|th|st|nd|rd|ko)?", s)
    if m:
        day = int(m.group(1))
        if 1 <= day <= 31:
            year, month = today.year, today.month
            if day < today.day:  # that day this month has passed -> next month
                month += 1
                if month > 12:
                    month, year = 1, year + 1
            day = min(day, calendar.monthrange(year, month)[1])
            return date(year, month, day)
    return None


# ---------------------------------------------------------------------------
# JSON slicing — the model may print reasoning before/after the JSON object.
# ---------------------------------------------------------------------------

def _slice_json(text: str) -> Optional[str]:
    """Return the first balanced {...} object in text, ignoring surrounding prose."""
    start = text.find("{")
    if start == -1:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        c = text[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def _build_entry(data: dict) -> Entry:
    """Validate a parsed dict into the right intent model (inferring if needed)."""
    intent = str(data.get("intent", "")).strip().lower()
    if intent not in ("order", "payment", "purchase", "expense"):
        # Infer from the fields the model did fill in.
        if data.get("category") is not None:
            intent = "expense"
        elif data.get("item") is not None or data.get("cost") is not None:
            intent = "purchase"
        elif data.get("product") is not None or data.get("quantity") is not None:
            intent = "order"
        else:
            intent = "payment"
    data = {**data, "intent": intent}

    if intent == "order":
        entry = NewOrder(**data)
        entry.delivery_date = parse_delivery(entry.delivery)
        return entry
    if intent == "purchase":
        return PurchaseEntry(**data)
    if intent == "expense":
        return ExpenseEntry(**data)
    return PaymentEntry(**data)


def entry_from_dict(data: dict) -> Entry:
    """Public builder: validate a raw extraction dict into an entry.

    Used to replay a *saved* extraction result (from the samples folder)
    through exactly the same confirm/save path the live LLM output takes.
    """
    return _build_entry(data)


# ---------------------------------------------------------------------------
# The LLM call.
# ---------------------------------------------------------------------------

_SYSTEM_PROMPT = """You convert a shopkeeper's short spoken note into ONE bookkeeping entry.
The note is messy, code-mixed Hindi/Marathi/Gujarati/English from speech recognition.

Return ONLY a single JSON object. No explanation, no markdown fences.

Pick exactly one "intent":

1) "order"  — a customer ordering a product. Fields:
   customer (string), product (string), quantity (integer),
   customizations_add (array of strings), customizations_remove (array of strings),
   unit_price (number, per-item price if mentioned), advance (number, advance paid now),
   payment_mode (one of: cash, upi, bank, card),
   delivery (COPY the spoken delivery phrase exactly, e.g. "kal tak", "Saturday ko", "25 tareekh").

2) "payment" — money received or paid. Fields:
   customer (string), amount (number),
   direction ("in" if received/mila, "out" if paid/diya),
   mode (one of: cash, upi, bank, card).

3) "purchase" — stock/raw material bought for the business. Fields:
   item (string), quantity (number), unit (string, e.g. kg, dozen, packet), cost (number, total spent).

4) "expense" — a running business cost that is NOT raw material: paying a helper,
   delivery/courier/petrol, or other overheads. Fields:
   amount (number), category (one of: labor, delivery, other),
   mode (one of: cash, upi, bank, card), note (string, short description, optional).
   category = "labor" for helpers/workers/wages, "delivery" for courier/transport/petrol,
   "other" for anything else. If several costs are said in one note, extract only the FIRST.

Rules:
- Use numbers for amounts and quantities. No currency symbols, no commas.
- NEVER compute totals, balances, or do any arithmetic. Only copy what was said.
- For delivery, copy the phrase; do NOT resolve it to a date.
- Use null for anything not mentioned. Omit no top-level "intent".
"""


def _call_llm(transcript: str, key: str) -> str:
    """One call to sarvam-105b. Returns the raw message text (may wrap JSON)."""
    try:
        from openai import OpenAI
    except ImportError as exc:  # pragma: no cover - only if dep missing
        raise RuntimeError("OpenAI SDK not installed (add 'openai' and rebuild).") from exc

    client = OpenAI(api_key=key, base_url=SARVAM_BASE_URL)
    resp = client.chat.completions.create(
        model=EXTRACT_MODEL,
        temperature=0.1,  # low: we want deterministic extraction, not creativity
        messages=[
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": transcript},
        ],
    )
    return resp.choices[0].message.content or ""


# ---------------------------------------------------------------------------
# Public API.
# ---------------------------------------------------------------------------

@dataclass
class Attempt:
    """One extraction attempt — logged to entry_log by the caller."""

    raw: str
    data: Optional[dict] = None   # validated model dump when it parsed
    error: Optional[str] = None


@dataclass
class ExtractResult:
    entry: Optional[Entry]
    attempts: list[Attempt] = field(default_factory=list)
    model: str = EXTRACT_MODEL
    error: Optional[str] = None


def key_configured() -> bool:
    """True when extraction can run (the Sarvam key is set)."""
    return sarvam_api_key() is not None


def extract_entry(transcript: str) -> ExtractResult:
    """Extract a structured entry from a transcript. Tries once, retries once.

    Pure (no DB): returns every attempt so the caller can log them. When the
    key is missing, returns an error and lets the UI fall back to samples.
    """
    transcript = (transcript or "").strip()
    key = sarvam_api_key()
    if not key:
        return ExtractResult(entry=None, error="Extraction key not set")
    if not transcript:
        return ExtractResult(entry=None, error="Kuch sunai nahi diya")

    attempts: list[Attempt] = []
    for _ in range(2):  # first try + one retry
        try:
            raw = _call_llm(transcript, key)
        except Exception as exc:  # noqa: BLE001 - surface a short message, never crash
            attempts.append(Attempt(raw="", error=str(exc)))
            continue

        chunk = _slice_json(raw)
        if not chunk:
            attempts.append(Attempt(raw=raw, error="No JSON in response"))
            continue
        try:
            data = json.loads(chunk)
            entry = _build_entry(data)
        except (json.JSONDecodeError, ValidationError, ValueError, TypeError) as exc:
            attempts.append(Attempt(raw=raw, error=str(exc)))
            continue

        attempts.append(Attempt(raw=raw, data=entry.model_dump(mode="json")))
        return ExtractResult(entry=entry, attempts=attempts)

    return ExtractResult(
        entry=None,
        attempts=attempts,
        error="Samajh nahi aaya. Phir se boliye.",
    )


# Canned samples now live as saved transcript + extraction JSON in app/samples/
# and are replayed via app.sample_data using entry_from_dict() above, so the
# confirm/save flow works in a fresh clone with no key.
