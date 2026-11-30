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
import os
import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field, ValidationError, field_validator

from app.clock import today_ist
from app.stt import sarvam_api_key

SARVAM_BASE_URL = "https://api.sarvam.ai/v1"
# Extraction model, overridable so a slow run can drop to e.g. sarvam-30b.
EXTRACT_MODEL = os.environ.get("SARVAM_LLM_MODEL", "sarvam-105b")
# Hard timeout (seconds) on the Sarvam call, so a slow/hung request can't block.
EXTRACT_TIMEOUT = 30.0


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
    # The model fills whichever the user said — a per-item price OR a whole-order
    # total — never both, and never computes one from the other. Python
    # reconciles them (calc.order_amounts).
    unit_price: Optional[float] = None    # per-item / per-hamper price, if said
    total: Optional[float] = None         # whole-order amount, if said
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

    @field_validator("unit_price", "total", "advance", mode="before")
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
    today = today or today_ist()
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

# Kept short: the json_schema response_format (below) enforces the field shape,
# so the prompt only carries the rules the schema can't express.
_SYSTEM_PROMPT = """Turn a shopkeeper's short, code-mixed (Hindi/Marathi/Gujarati/English) spoken note into ONE bookkeeping entry as JSON. Copy only what was said; never do arithmetic.

Pick one "intent":
- "order": customer, product, quantity, customizations_add[], customizations_remove[], unit_price, total, advance, payment_mode (cash/upi/bank/card), delivery.
  Put the price in EXACTLY ONE of unit_price (per-item) or total (whole order) — whichever was said — and leave the other null. Never convert between them.
  delivery: copy the spoken phrase (e.g. "kal tak", "Saturday ko", "25 tareekh"); do NOT resolve it to a date.
- "payment": customer, amount, direction ("in" if received/mila, "out" if paid/diya), mode (cash/upi/bank/card).
- "purchase": item, quantity, unit (kg/dozen/packet…), cost (total spent).
- "expense" (non-stock cost: helper/courier/petrol/overhead): amount, category (labor/delivery/other), mode, note. If several costs, take the FIRST.

Use null for anything not said. Numbers only (no ₹, no commas)."""


# ---------------------------------------------------------------------------
# One combined JSON Schema, derived from the four intent models, so the reply is
# constrained to our field names. All fields nullable and nothing required, so
# the SAME schema also fits the correction call (which returns a partial).
# ---------------------------------------------------------------------------

def _clean_prop(spec: dict) -> dict:
    """Trim pydantic noise and collapse Optional anyOf -> a nullable type."""
    spec = {k: v for k, v in spec.items() if k not in ("default", "title")}
    if "anyOf" in spec:
        subs = spec["anyOf"]
        non_null = [s for s in subs if s.get("type") != "null"]
        has_null = any(s.get("type") == "null" for s in subs)
        base = _clean_prop(non_null[0]) if non_null else {}
        t = base.get("type")
        if has_null and isinstance(t, str):
            base["type"] = [t, "null"]
        return base
    return spec


def _build_response_format() -> dict:
    props: dict = {}
    for model in (NewOrder, PaymentEntry, PurchaseEntry, ExpenseEntry):
        for name, spec in model.model_json_schema().get("properties", {}).items():
            if name == "intent":
                continue
            props.setdefault(name, _clean_prop(spec))
    props["intent"] = {"type": "string", "enum": ["order", "payment", "purchase", "expense"]}
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "bookkeeping_entry",
            "schema": {
                "type": "object",
                "properties": props,
                "additionalProperties": False,
            },
        },
    }


try:
    _RESPONSE_FORMAT = _build_response_format()
except Exception:  # noqa: BLE001 - never let a schema quirk block app startup
    _RESPONSE_FORMAT = {"type": "json_object"}

# Log the actual outgoing request body exactly once, so we can confirm it really
# carries "reasoning_effort": null (and the response_format / max_tokens).
_LOGGED_BODY = False


def _log_body_once(request) -> None:
    global _LOGGED_BODY
    if _LOGGED_BODY:
        return
    _LOGGED_BODY = True
    try:
        body = request.read().decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - logging must never break the request
        body = "<unreadable>"
    print(f"[sarvam] request body: {body}", flush=True)


def _sarvam_chat(system_prompt: str, user_content: str, key: str) -> str:
    """One Sarvam chat call with reasoning OFF, schema-constrained, length-capped.

    reasoning_effort is sent as null via extra_body (the SDK drops top-level None),
    so sarvam-105b doesn't burn the budget reasoning and time out. Returns the raw
    message text (may still wrap JSON; the caller slices it).
    """
    try:
        import httpx
        from openai import OpenAI
    except ImportError as exc:  # pragma: no cover - only if a dep is missing
        raise RuntimeError("OpenAI SDK not installed (add 'openai' and rebuild).") from exc

    with httpx.Client(
        timeout=EXTRACT_TIMEOUT, event_hooks={"request": [_log_body_once]}
    ) as http_client:
        client = OpenAI(
            api_key=key,
            base_url=SARVAM_BASE_URL,
            http_client=http_client,
            max_retries=0,  # keep latency predictable; we retry at a higher level
        )
        resp = client.chat.completions.create(
            model=EXTRACT_MODEL,
            temperature=0.1,  # low: deterministic extraction, not creativity
            max_tokens=500,   # JSON is small; no need for a big budget
            response_format=_RESPONSE_FORMAT,
            extra_body={"reasoning_effort": None},  # -> "reasoning_effort": null
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        )
        return resp.choices[0].message.content or ""


def _call_llm(transcript: str, key: str) -> str:
    """One extraction call. Returns the raw message text (may wrap JSON)."""
    return _sarvam_chat(_SYSTEM_PROMPT, transcript, key)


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


# ---------------------------------------------------------------------------
# Spoken corrections: a short utterance + the current entry -> only the changed
# fields. The model edits; Python merges and recomputes every number.
# ---------------------------------------------------------------------------

_CORRECTION_SYSTEM = """You are editing ONE bookkeeping entry from a spoken correction.
You are given the CURRENT entry as JSON and a short spoken correction (messy,
code-mixed Hindi/Marathi/Gujarati/English from speech recognition).

Return ONLY a JSON object containing the fields that CHANGE — leave out every
field that stays the same. Use the SAME field names as the entry. Use null to
clear a field.

Rules:
- NEVER compute totals, balances, or do any arithmetic. Only copy what was said.
- For an order price: if the user gives a PER-ITEM price use "unit_price"; if a
  WHOLE-ORDER amount use "total"; set the other to null. Never convert between them.
- payment_mode / mode is one of: cash, upi, bank, card.
- Return ONLY the JSON object — no prose, no markdown fences.

Examples (correction -> JSON to return):
  "nahi, 1500 per hamper"   -> {"unit_price": 1500, "total": null}
  "kul 9000"                -> {"total": 9000, "unit_price": null}
  "advance 4000 tha"        -> {"advance": 4000}
  "Patil kaku ka order hai" -> {"customer": "Patil kaku"}
  "cash nahi, UPI se"       -> {"payment_mode": "upi"}
  "teen nahi, paanch hamper"-> {"quantity": 5}
"""


def extract_correction(transcript: str, current: dict) -> Optional[dict]:
    """Parse a spoken correction into a dict of only the changed fields.

    `current` is the entry as it stands (schema field names). Returns the partial
    change dict, or None when there's no key, nothing was said, or it didn't parse.
    Pure (no DB); the caller merges the result in Python.
    """
    transcript = (transcript or "").strip()
    key = sarvam_api_key()
    if not key or not transcript:
        return None
    user = (
        "CURRENT ENTRY (JSON):\n"
        + json.dumps(current, ensure_ascii=False)
        + "\n\nSPOKEN CORRECTION:\n"
        + transcript
    )
    try:
        raw = _sarvam_chat(_CORRECTION_SYSTEM, user, key)
    except Exception:  # noqa: BLE001 - the caller degrades gracefully to None
        return None

    chunk = _slice_json(raw)
    if not chunk:
        return None
    try:
        data = json.loads(chunk)
    except (json.JSONDecodeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


# Canned samples now live as saved transcript + extraction JSON in app/samples/
# and are replayed via app.sample_data using entry_from_dict() above, so the
# confirm/save flow works in a fresh clone with no key.
