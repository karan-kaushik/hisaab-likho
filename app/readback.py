"""The spoken read-aloud summary — written in the entry's own language.

The confirm screen reads a short line back to the shopkeeper so they can say
"haan, sahi hai". That line follows the entry's language:

- Hindi   (hi-IN): Devanagari, e.g. "शर्मा जी, 5 hamper, ₹6,000, ₹2,000 GPay मिला, ₹4,000 बाकी, सही है?"
- Marathi (mr-IN): Devanagari, e.g. "पाटील जी, 3 hamper, ₹3,600, ₹1,000 GPay मिळाले, ₹2,600 बाकी, बरोबर आहे का?"
- English (en-IN): Latin, e.g. "Priya, 5 hamper, ₹6,000, ₹2,000 GPay received, ₹4,000 balance. Correct?"

Every rupee here is computed in Python (``calculations.order_amounts``) — the
language model never does arithmetic. This module only picks words and phrases.
"""

from __future__ import annotations

from app import calculations as calc

# Spoken payment-mode words per language. UPI is read as "GPay", the most common
# spoken form (and what the example read-backs use).
_MODE_WORDS = {
    "hi-IN": {"cash": "कैश", "upi": "GPay", "bank": "बैंक", "card": "कार्ड"},
    "mr-IN": {"cash": "कॅश", "upi": "GPay", "bank": "बँक", "card": "कार्ड"},
    "en-IN": {"cash": "cash", "upi": "GPay", "bank": "bank", "card": "card"},
}

# Spoken words for an expense category, per language (used when the entry has no
# free-text note to read instead).
_CATEGORY_WORDS = {
    "hi-IN": {"labor": "मज़दूरी", "delivery": "डिलीवरी", "other": "खर्चा"},
    "mr-IN": {"labor": "मजुरी", "delivery": "डिलिव्हरी", "other": "खर्च"},
    "en-IN": {"labor": "labour", "delivery": "delivery", "other": "expense"},
}


def _rupee(amount) -> str:
    return f"₹{(amount or 0):,.0f}"


def _mode_word(lang: str, mode) -> str:
    return _MODE_WORDS.get(lang, _MODE_WORDS["hi-IN"]).get(mode or "", "")


def _tidy(text: str) -> str:
    """Collapse the double space a missing payment mode can leave behind."""
    return " ".join(text.split())


def spoken_summary(state: dict) -> str:
    """The read-aloud line for this entry, in the entry's language."""
    lang = state.get("language") or "hi-IN"
    if lang not in _MODE_WORDS:
        lang = "hi-IN"
    intent = state["intent"]
    if intent == "order":
        return _order(state, lang)
    if intent == "payment":
        return _payment(state, lang)
    if intent == "expense":
        return _expense(state, lang)
    return _purchase(state, lang)


def _order(state: dict, lang: str) -> str:
    totals = calc.order_amounts(
        state["quantity"], state.get("unit_price"), state.get("total"),
        state["advance"],
    )
    qty = int(state["quantity"] or 0)
    product = state.get("product") or "item"
    mode = _mode_word(lang, state.get("payment_mode"))
    has_advance = bool(totals["advance"] and totals["advance"] > 0)
    customer = (state.get("customer") or "").strip()
    total = _rupee(totals["total"] or 0)
    advance = _rupee(totals["advance"])
    balance = _rupee(totals["balance"])

    if lang == "hi-IN":
        who = f"{customer} जी" if customer else "ऑर्डर"
        parts = [who, f"{qty} {product}", total]
        if has_advance:
            parts.append(f"{advance} {mode} मिला")
        parts.append(f"{balance} बाकी")
        return _tidy(", ".join(parts) + ", सही है?")

    if lang == "mr-IN":
        who = f"{customer} जी" if customer else "ऑर्डर"
        parts = [who, f"{qty} {product}", total]
        if has_advance:
            parts.append(f"{advance} {mode} मिळाले")
        parts.append(f"{balance} बाकी")
        return _tidy(", ".join(parts) + ", बरोबर आहे का?")

    who = customer or "Order"
    parts = [who, f"{qty} {product}", total]
    if has_advance:
        parts.append(f"{advance} {mode} received")
    parts.append(f"{balance} balance")
    return _tidy(", ".join(parts) + ". Correct?")


def _payment(state: dict, lang: str) -> str:
    amount = _rupee(state.get("amount"))
    mode = _mode_word(lang, state.get("mode"))
    customer = (state.get("customer") or "").strip()
    received = state.get("direction", "in") == "in"

    if lang == "hi-IN":
        who = f"{customer} जी" if customer else "Customer"
        if received:
            return _tidy(f"{who} से {amount} {mode} मिला, सही है?")
        return _tidy(f"{who} को {amount} {mode} दिया, सही है?")

    if lang == "mr-IN":
        who = f"{customer} जी" if customer else "Customer"
        if received:
            return _tidy(f"{who} कडून {amount} {mode} मिळाले, बरोबर आहे का?")
        return _tidy(f"{who} ला {amount} {mode} दिले, बरोबर आहे का?")

    who = customer or "customer"
    if received:
        return _tidy(f"Received {amount} {mode} from {who}. Correct?")
    return _tidy(f"Paid {amount} {mode} to {who}. Correct?")


def _expense(state: dict, lang: str) -> str:
    amount = _rupee(state.get("amount"))
    mode = _mode_word(lang, state.get("mode"))
    category = state.get("category") or "other"
    note = (state.get("note") or "").strip()
    # Read the free-text note when there is one, else the category word.
    subject = note or _CATEGORY_WORDS.get(lang, _CATEGORY_WORDS["hi-IN"]).get(
        category, _CATEGORY_WORDS["hi-IN"]["other"]
    )

    if lang == "hi-IN":
        return _tidy(f"{subject} के लिए {amount} {mode} दिया, सही है?")
    if lang == "mr-IN":
        return _tidy(f"{subject} साठी {amount} {mode} दिले, बरोबर आहे का?")
    return _tidy(f"Paid {amount} {mode} for {subject}. Correct?")


def _purchase(state: dict, lang: str) -> str:
    qty = int(state.get("quantity") or 0)
    unit = (state.get("unit") or "").strip()
    cost = _rupee(state.get("cost"))
    item = state.get("item") or "item"
    qty_unit = _tidy(f"{qty} {unit}")

    if lang == "hi-IN":
        return _tidy(f"{item} {qty_unit}, {cost} में खरीदा, सही है?")
    if lang == "mr-IN":
        return _tidy(f"{item} {qty_unit}, {cost} ला घेतले, बरोबर आहे का?")
    return _tidy(f"Bought {item} {qty_unit} for {cost}. Correct?")
