"""Optional server-side speech-to-text via Sarvam.

The default STT is the browser's Web Speech API (zero keys). This module is the
*optional upgrade*: it only runs when ``SARVAM_API_KEY`` is set. It never does
any business logic — it just turns recorded audio into a transcript string.

Flow: browser-recorded audio (webm/ogg/mp4) -> FFmpeg -> 16 kHz mono WAV ->
Sarvam /speech-to-text (saaras:v4, code-mix, automatic language detection).

We shell out to FFmpeg (installed in the image) on purpose — no Python audio
libraries (sounddevice etc.) are used anywhere.
"""

import os
import subprocess
import tempfile

import requests

SARVAM_STT_URL = "https://api.sarvam.ai/speech-to-text"
SARVAM_MODEL = "saaras:v4"  # latest; supports mode + auto language detection
# Hard timeouts (seconds) so a hung conversion or request can never block.
FFMPEG_TIMEOUT = 30
SARVAM_TIMEOUT = 30


def sarvam_api_key() -> str | None:
    """The Sarvam key from the environment, or None when it's not configured."""
    key = os.environ.get("SARVAM_API_KEY", "").strip()
    return key or None


def server_stt_enabled() -> bool:
    """True when the optional server transcription path is available."""
    return sarvam_api_key() is not None


def _to_wav_16k_mono(audio_bytes: bytes, suffix: str) -> bytes:
    """Convert any browser audio blob to 16 kHz mono WAV using FFmpeg."""
    suffix = suffix if suffix.startswith(".") else "." + suffix
    with tempfile.TemporaryDirectory() as tmp:
        in_path = os.path.join(tmp, "input" + suffix)
        out_path = os.path.join(tmp, "output.wav")
        with open(in_path, "wb") as fh:
            fh.write(audio_bytes)
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-i", in_path, "-ar", "16000", "-ac", "1", out_path],
                check=True,
                capture_output=True,
                timeout=FFMPEG_TIMEOUT,
            )
        except FileNotFoundError as exc:  # ffmpeg missing (e.g. local non-docker run)
            raise RuntimeError("FFmpeg not installed on the server.") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Audio conversion timed out.") from exc
        except subprocess.CalledProcessError as exc:
            raise RuntimeError("Could not convert the recorded audio.") from exc
        with open(out_path, "rb") as fh:
            return fh.read()


def transcribe(audio_bytes: bytes, suffix: str = ".webm") -> tuple[str, str | None]:
    """Transcribe recorded audio with Sarvam. Returns (transcript, language_code).

    Raises RuntimeError with a short message on any failure so the caller can
    show it in the UI — we never crash the app over a key or network problem.
    """
    key = sarvam_api_key()
    if not key:
        raise RuntimeError("Key not set")

    wav = _to_wav_16k_mono(audio_bytes, suffix)

    resp = requests.post(
        SARVAM_STT_URL,
        headers={"api-subscription-key": key},
        files={"file": ("audio.wav", wav, "audio/wav")},
        data={
            "model": SARVAM_MODEL,
            "mode": "codemix",          # keep mixed Hindi/English words as spoken
            "language_code": "unknown",  # automatic language detection
        },
        timeout=SARVAM_TIMEOUT,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"Sarvam STT returned {resp.status_code}.")

    body = resp.json()
    transcript = (body.get("transcript") or "").strip()
    return transcript, body.get("language_code")
