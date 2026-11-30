"""App-wide language: the default (per browser) + the one-time "next entry" override.

There is no longer a per-entry language picker. Instead there is one default
language, chosen on the Settings screen and remembered in the browser via
NiceGUI user storage. The home screen's chip can switch the language for the
*next entry only*, after which it falls back to the default again.

All the storage reads are lazy (inside functions) because ``app.storage.user``
is only available inside a request/page context, never at import time.
"""

from __future__ import annotations

from typing import Optional

from nicegui import app

# The three languages the app supports. Codes double as Web Speech / speech
# synthesis language tags and as Sarvam's detected language codes.
LANGUAGES = [
    ("hi-IN", "Hindi"),
    ("mr-IN", "Marathi"),
    ("en-IN", "English"),
]
CODES = [code for code, _ in LANGUAGES]
LABELS = {code: label for code, label in LANGUAGES}
DEFAULT_LANGUAGE = "hi-IN"


def label_for(code: Optional[str]) -> str:
    """Human label for a code, falling back to the default language's label."""
    return LABELS.get(normalize(code) or DEFAULT_LANGUAGE, LABELS[DEFAULT_LANGUAGE])


def normalize(code: Optional[str]) -> Optional[str]:
    """Map any incoming code to one of our three, or None.

    Accepts exact codes ("mr-IN"), bare bases ("mr", "hi") and differently
    cased variants. Anything else (e.g. Sarvam detecting Gujarati/Tamil) returns
    None, so callers can fall back to the default.
    """
    if not code:
        return None
    code = str(code).strip()
    if code in LABELS:
        return code
    base = code.split("-")[0].lower()
    for c in CODES:
        if c.split("-")[0] == base:
            return c
    return None


def default_language() -> str:
    """The app-wide default language chosen in Settings (per browser)."""
    try:
        val = app.storage.user.get("language")
    except Exception:  # noqa: BLE001 - no storage context yet -> use the default
        val = None
    return normalize(val) or DEFAULT_LANGUAGE


def next_entry_language() -> str:
    """Language the next entry should use: the one-time override, else default."""
    try:
        val = app.storage.user.get("next_language")
    except Exception:  # noqa: BLE001
        val = None
    return normalize(val) or default_language()


def set_default_language(code: Optional[str]) -> None:
    app.storage.user["language"] = normalize(code) or DEFAULT_LANGUAGE


def set_next_language(code: Optional[str]) -> None:
    """Set the one-time override used for the next entry only."""
    app.storage.user["next_language"] = normalize(code) or default_language()


def clear_next_language() -> None:
    """Drop the override so we fall back to the default again (after an entry)."""
    try:
        app.storage.user["next_language"] = None
    except Exception:  # noqa: BLE001
        pass


def cycle_next(code: Optional[str]) -> str:
    """Next language in the list — for the tappable chip (hi -> mr -> en -> hi)."""
    current = normalize(code) or DEFAULT_LANGUAGE
    return CODES[(CODES.index(current) + 1) % len(CODES)]
