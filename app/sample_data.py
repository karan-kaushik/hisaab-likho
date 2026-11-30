"""Canned sample entries — saved transcript + saved extraction JSON.

These make the full confirm -> save flow work with NO API key: instead of
calling the LLM, the confirm screen loads a saved extraction result from
``app/samples/<id>.json`` and replays it through exactly the same code path the
live model output would take (``extract.entry_from_dict``).

Each file holds: id, label (button text), transcript (what was "heard"), and
``extracted`` (the raw JSON an extraction would have produced).
"""

import json
from pathlib import Path
from typing import List, Optional

from app import extract
from app.extract import Entry

SAMPLES_DIR = Path(__file__).parent / "samples"

# Display order for the buttons on the home screen.
SAMPLE_IDS = ["order", "purchase", "payment", "expense", "marathi"]


def _load(sample_id: str) -> Optional[dict]:
    path = SAMPLES_DIR / f"{sample_id}.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def list_samples() -> List[dict]:
    """The available samples, in display order: {id, label, transcript}."""
    out: List[dict] = []
    for sample_id in SAMPLE_IDS:
        data = _load(sample_id)
        if data:
            out.append(
                {
                    "id": sample_id,
                    "label": data.get("label", sample_id.title()),
                    "transcript": data.get("transcript", ""),
                }
            )
    return out


def sample_transcript(sample_id: str) -> str:
    data = _load(sample_id)
    return (data or {}).get("transcript", "")


def sample_language(sample_id: str) -> Optional[str]:
    """The language saved on the sample (drives its spoken readback)."""
    data = _load(sample_id)
    return (data or {}).get("language")


def sample_entry(sample_id: str) -> Optional[Entry]:
    """Build a validated entry from the saved extraction JSON, or None."""
    data = _load(sample_id)
    if not data or "extracted" not in data:
        return None
    try:
        return extract.entry_from_dict(data["extracted"])
    except Exception:  # noqa: BLE001 - a bad sample should never crash the UI
        return None
