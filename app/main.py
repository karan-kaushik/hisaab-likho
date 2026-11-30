"""hisaab-likho — voice-first bookkeeping. Home, listening, and confirm screens."""

import asyncio
import json
import os
from string import Template
from typing import Optional

from fastapi import File, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from nicegui import app, run, ui

from app import calculations as calc
from app import clock
from app import extract
from app import language
from app import readback
from app import sample_data
from app import save as save_entry
from app import stt
from app import theme
from app.db import get_session, init_db
from app.models import EntryLog

# Signs the per-browser user-storage cookie. A built-in default keeps the app
# running with no env file; set HISAAB_STORAGE_SECRET to override in production.
STORAGE_SECRET = os.environ.get("HISAAB_STORAGE_SECRET", "hisaab-likho-dev-secret")

# Build tables + seed once the server starts (after the db is healthy).
app.on_startup(init_db)

# Romanised Hindi weekday names, to match the mockup's date line.
_WEEKDAYS = [
    "Somvaar", "Mangalvaar", "Budhvaar", "Guruvaar",
    "Shukravaar", "Shanivaar", "Ravivaar",
]

CARD_SHADOW = "0 1px 3px rgba(16, 25, 40, 0.05)"


def rupee(amount: float) -> str:
    return f"₹{amount:,.0f}"


def today_line() -> str:
    now = clock.now_ist()
    return f"{_WEEKDAYS[now.weekday()]}, {now.day} {now.strftime('%b')}"


def summary_card(label: str, value: str, value_color: str) -> None:
    with ui.card().classes("w-full").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
        f"box-shadow:{CARD_SHADOW}; border:none; padding:18px; gap:10px"
    ):
        ui.label(label).style(
            f"color:{theme.TEXT_SECONDARY}; font-size:15px; font-weight:500"
        )
        ui.label(value).style(
            f"color:{value_color}; font-size:30px; font-weight:700; line-height:1"
        )


def entry_row(item: dict) -> None:
    is_in = item["direction"] == "in"
    icon = "south_west" if is_in else "north_east"      # down-left / up-right
    tint = theme.TEAL_TINT if is_in else theme.ORANGE_TINT
    fg = theme.TEAL if is_in else theme.ORANGE
    amount_color = theme.TEAL if is_in else theme.TEXT_MAIN
    sign = "+" if is_in else "−"
    subtitle = f"{item['subtitle']} · {clock.to_ist(item['when']).strftime('%H:%M')}"

    with ui.row().classes("w-full items-center no-wrap").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_ROW};"
        f"box-shadow:{CARD_SHADOW}; padding:14px 16px; gap:12px"
    ):
        with ui.element("div").style(
            f"width:44px; height:44px; border-radius:50%; background:{tint};"
            "display:flex; align-items:center; justify-content:center; flex:none"
        ):
            ui.icon(icon).style(f"color:{fg}; font-size:22px")

        with ui.column().classes("gap-0").style("flex:1; min-width:0"):
            ui.label(item["title"]).style(
                f"color:{theme.TEXT_MAIN}; font-weight:600; font-size:16px"
            )
            ui.label(subtitle).style(
                f"color:{theme.TEXT_SECONDARY}; font-size:13px"
            )

        ui.label(f"{sign}{rupee(item['amount'])}").style(
            f"color:{amount_color}; font-weight:700; font-size:16px; flex:none"
        )


# Bottom navigation — shared by every screen. Routing lives here.
_NAV_ITEMS = [
    ("home", "Home", "/"),
    ("receipt_long", "Orders", "/orders"),
    ("pending_actions", "Pending", "/pending"),
    ("account_balance_wallet", "Payments", "/payments"),
    ("insights", "Hisaab", "/hisaab"),
]


def nav_item(icon: str, label: str, path: str, active: bool = False) -> None:
    color = theme.TEAL if active else theme.TEXT_SECONDARY
    with ui.column().classes("items-center").style(
        "gap:2px; min-width:64px; min-height:44px; justify-content:center;"
        "cursor:pointer"
    ).on("click", lambda p=path: ui.navigate.to(p)):
        ui.icon(icon).style(f"color:{color}; font-size:24px")
        ui.label(label).style(
            f"color:{color}; font-size:12px; font-weight:{600 if active else 500}"
        )


def bottom_nav(active_path: str) -> None:
    """The shared bottom navigation bar. Pass the current page's path."""
    with ui.footer().style(
        f"background:{theme.CARD_BG}; border-top:1px solid {theme.BORDER};"
        "box-shadow:none; padding:6px 0"
    ):
        with ui.row().classes(
            "w-full max-w-md mx-auto justify-around items-center no-wrap"
        ):
            for icon, label, path in _NAV_ITEMS:
                nav_item(icon, label, path, active=(path == active_path))


def fmt_date(d) -> str:
    """'25 Nov' — the date style the mockups use."""
    return f"{d.day} {d.strftime('%b')}"


def _page_header(title: str, action_icon: str = "", action_tip: str = "") -> None:
    """Big bold screen title, with an optional round icon button on the right."""
    with ui.row().classes("w-full items-center justify-between no-wrap"):
        ui.label(title).style(
            f"color:{theme.TEXT_MAIN}; font-size:30px; font-weight:700; line-height:1.15"
        )
        if action_icon:
            ui.button(icon=action_icon).props("round flat").style(
                f"color:{theme.TEXT_MAIN}; border:1px solid {theme.BORDER};"
                f"background:{theme.CARD_BG}; width:44px; height:44px"
            ).tooltip(action_tip)


def _pill(text: str, bg: str, fg: str) -> None:
    ui.label(text).style(
        f"background:{bg}; color:{fg}; border-radius:999px; padding:5px 12px;"
        "font-size:13px; font-weight:700; white-space:nowrap"
    )


def _status_badge(row: dict) -> None:
    """Order fulfilment badge: Banana hai / Deliver ho gaya / Pura paid."""
    if not row["delivered"]:
        _pill("Banana hai", theme.ORANGE_TINT, theme.ORANGE)
    elif row["balance"] > 0:
        _pill("Deliver ho gaya", "#EEF0F2", theme.TEXT_SECONDARY)
    else:
        _pill("Pura paid", theme.TEAL_TINT, theme.TEAL)


def _custom_chip(chip: dict) -> None:
    add = chip["kind"] == "add"
    color = theme.TEAL if add else theme.ORANGE
    sign = "+" if add else "−"
    ui.label(f"{sign} {chip['text']}").style(
        f"color:{color}; border:1px solid {color}; border-radius:999px;"
        "padding:4px 12px; font-size:14px; font-weight:600; white-space:nowrap"
    )


def _baaki_label(balance: float) -> None:
    if balance > 0:
        ui.label(f"{rupee(balance)} baaki").style(
            f"color:{theme.ORANGE}; font-size:16px; font-weight:700"
        )
    else:
        ui.label("Kuch baaki nahi").style(
            f"color:{theme.TEAL}; font-size:16px; font-weight:700"
        )


def order_card(row: dict) -> None:
    """Full order card for the Orders screen (matches the mockup)."""
    with ui.card().classes("w-full").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
        f"box-shadow:{CARD_SHADOW}; border:none; padding:18px; gap:12px"
    ):
        with ui.row().classes("w-full items-center justify-between no-wrap").style(
            "gap:10px"
        ):
            ui.label(row["customer"]).style(
                f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700"
            )
            _status_badge(row)

        # Product × qty · delivery date. "Delivery" prefix only while pending.
        line = f"{row['product']} × {int(row['quantity'])}"
        if row["delivery_date"]:
            prefix = "" if row["delivered"] else "Delivery "
            line += f" · {prefix}{fmt_date(row['delivery_date'])}"
        ui.label(line).style(f"color:{theme.TEXT_SECONDARY}; font-size:15px")

        if row["chips"]:
            with ui.row().classes("items-center").style("gap:8px; flex-wrap:wrap"):
                for chip in row["chips"]:
                    _custom_chip(chip)

        with ui.row().classes("w-full items-center justify-between no-wrap").style(
            "gap:10px"
        ):
            ui.label(f"Total {rupee(row['total'])}").style(
                f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:600"
            )
            _baaki_label(row["balance"])


def _lang_chip(server_mode: bool) -> None:
    """Small language pill shown next to the mic button on the home screen."""
    if server_mode:
        with ui.row().classes("items-center no-wrap").style(
            f"background:{theme.TEAL_TINT}; color:{theme.TEAL}; border-radius:999px;"
            "padding:6px 14px; gap:6px"
        ):
            ui.icon("translate").style("font-size:16px")
            ui.label("Auto").style("font-size:14px; font-weight:700")
            ui.label("· apne aap pehchaanenge").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:12px; font-weight:500"
            )
        return

    current = language.next_entry_language()
    with ui.row().classes("items-center no-wrap").style(
        f"background:{theme.TEAL_TINT}; color:{theme.TEAL}; border-radius:999px;"
        "padding:6px 14px; gap:6px; cursor:pointer"
    ) as chip:
        ui.icon("translate").style("font-size:16px")
        chip_lbl = ui.label(language.label_for(current)).style(
            "font-size:14px; font-weight:700"
        )
        ui.icon("swap_horiz").style("font-size:16px")

    def _cycle() -> None:
        nxt = language.cycle_next(language.next_entry_language())
        language.set_next_language(nxt)
        chip_lbl.set_text(language.label_for(nxt))
        ui.notify(f"Agli entry: {language.label_for(nxt)}", type="info")

    chip.on("click", _cycle)


@ui.page("/")
def home():
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    server_mode = stt.server_stt_enabled()

    with get_session() as session:
        orders_today = calc.todays_order_count(session)
        money_in = calc.money_in_today(session)
        money_out = calc.money_out_today(session)
        baaki = calc.outstanding_balance(session)
        activity = calc.recent_activity(session)

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 110px 20px; gap:20px"
    ):
        # Header: date above bold English title, settings icon on the right.
        with ui.row().classes("w-full items-start justify-between no-wrap"):
            with ui.column().classes("gap-0"):
                ui.label(today_line()).style(
                    f"color:{theme.TEXT_SECONDARY}; font-size:15px; font-weight:500"
                )
                ui.label("Hisaab Likho").style(
                    f"color:{theme.TEXT_MAIN}; font-size:30px; font-weight:700;"
                    "line-height:1.15"
                )
            ui.button(
                icon="settings", on_click=lambda: ui.navigate.to("/settings")
            ).props("round flat").style(
                f"color:{theme.TEXT_MAIN}; border:1px solid {theme.BORDER};"
                f"background:{theme.CARD_BG}; width:44px; height:44px"
            ).tooltip("Settings")

        # Summary cards: 2x2. Money-in teal, Baaki orange; others dark.
        with ui.grid(columns=2).classes("w-full").style("gap:14px"):
            summary_card("Aaj ke orders", str(orders_today), theme.TEXT_MAIN)
            summary_card("Paise aaye", rupee(money_in), theme.TEAL)
            summary_card("Paise gaye", rupee(money_out), theme.TEXT_MAIN)
            summary_card("Baaki", rupee(baaki), theme.ORANGE)

        # Today's entries
        ui.label("Aaj ki entries").style(
            f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700;"
            "margin-top:4px"
        )
        with ui.column().classes("w-full").style("gap:12px"):
            if not activity:
                ui.label("Abhi tak koi entry nahi — mic dabaakar boliye.").style(
                    f"color:{theme.TEXT_SECONDARY}"
                )
            for item in activity:
                entry_row(item)

        # "Try a sample" — runs the real confirm flow from saved results, so
        # the whole speak -> confirm -> save loop works with no API key.
        ui.label("Sample se try karein").style(
            f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700;"
            "margin-top:4px"
        )
        with ui.grid(columns=2).classes("w-full").style("gap:10px"):
            for s in sample_data.list_samples():
                ui.button(
                    s["label"],
                    on_click=lambda sid=s["id"]: ui.navigate.to(f"/confirm?sample={sid}"),
                ).props("unelevated").classes("w-full").style(
                    f"background:{theme.CARD_BG}; color:{theme.TEAL}; height:52px;"
                    f"border:1px solid {theme.BORDER}; border-radius:{theme.RADIUS_ROW};"
                    "font-weight:600; font-size:15px"
                )

        # Mic button + caption, centered near the bottom.
        with ui.column().classes("w-full items-center").style(
            "gap:12px; margin-top:16px"
        ):
            ui.button(
                icon="mic", on_click=lambda: ui.navigate.to("/listen")
            ).props("round unelevated size=xl").style(
                f"width:88px; height:88px; min-height:88px; background:{theme.TEAL};"
                "color:#ffffff; box-shadow:0 12px 26px rgba(14, 107, 90, 0.32)"
            ).tooltip("Bolkar entry karein")

            # Language chip, right by the mic. With a Sarvam key STT auto-detects
            # the language (static "Auto"); otherwise tapping it switches the
            # language for the NEXT entry only, then it reverts to the default.
            _lang_chip(server_mode)

            ui.label("Tap karke boliye").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:16px; font-weight:500"
            )

    bottom_nav("/")


# ---------------------------------------------------------------------------
# Listening screen (prompt 2): speak -> transcribe.
#
# Default path: the browser's Web Speech API (no key). Optional upgrade: when
# SARVAM_API_KEY is set we record with MediaRecorder, POST to /api/transcribe,
# and Sarvam transcribes it. Python never touches the microphone.
# ---------------------------------------------------------------------------

_CLOSE_SVG = (
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" '
    'stroke="currentColor" stroke-width="2.4" stroke-linecap="round">'
    '<path d="M6 6l12 12M18 6L6 18"/></svg>'
)

_MIC_SVG = (
    '<svg width="34" height="34" viewBox="0 0 24 24" fill="#ffffff">'
    '<path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 '
    '0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>'
)

_LISTEN_CSS = Template(
    """
.hl-wrap { min-height: 100vh; display: flex; flex-direction: column; }

.hl-close {
  width: 52px; height: 52px; border-radius: 50%;
  background: $CARD_BG; border: 1px solid $BORDER; color: $TEXT_MAIN;
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  flex: none;
}

.hl-pill {
  background: $TEAL_TINT; color: $TEAL; border-radius: 999px;
  padding: 9px 18px; font-size: 15px; font-weight: 600;
  display: flex; align-items: center; gap: 4px; cursor: pointer;
  user-select: none;
}
.hl-pill.static { cursor: default; }

.hl-status {
  color: $TEXT_MAIN; font-size: 30px; font-weight: 700;
  text-align: center; line-height: 1.2;
}
.hl-timer { color: $TEXT_SECONDARY; font-size: 17px; font-weight: 500; text-align: center; }

.hl-wave { display: flex; align-items: center; justify-content: center; gap: 5px; height: 84px; }
.hl-wave span {
  width: 5px; height: 40px; border-radius: 3px; background: $TEAL;
  transform: scaleY(0.25); transform-origin: center;
}
.hl-wave.active span { animation: hlbar 0.9s ease-in-out infinite; }
.hl-wave.active span:nth-child(odd)  { animation-duration: 1.15s; }
.hl-wave.active span:nth-child(3n)   { animation-duration: 0.7s; }
.hl-wave.active span:nth-child(3n+1) { animation-delay: 0.15s; }
@keyframes hlbar {
  0%, 100% { transform: scaleY(0.25); }
  50%      { transform: scaleY(1.3); }
}

.hl-card {
  background: $CARD_BG; border-radius: $RADIUS_CARD;
  box-shadow: 0 1px 3px rgba(16, 25, 40, 0.05);
  padding: 22px; min-height: 150px;
}
.hl-card-label {
  color: $TEXT_SECONDARY; font-size: 13px; font-weight: 700; letter-spacing: 0.08em;
}
.hl-text { margin-top: 14px; font-size: 26px; font-weight: 600; line-height: 1.4; }
.hl-final { color: $TEXT_MAIN; }
.hl-interim { color: $TEXT_SECONDARY; }

.hl-action {
  width: 92px; height: 92px; border-radius: 50%; border: none; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}
.hl-action.stop { background: $ORANGE; box-shadow: 0 12px 26px rgba(180, 83, 10, 0.32); }
.hl-action.mic  { background: $TEAL;   box-shadow: 0 12px 26px rgba(14, 107, 90, 0.32); }
.hl-action:disabled { opacity: 0.6; cursor: default; }
.hl-stop-square { width: 30px; height: 30px; border-radius: 8px; background: #ffffff; }

.hl-action-caption { color: $TEXT_MAIN; font-size: 17px; font-weight: 700; text-align: center; }
.hl-action-sub { color: $TEXT_SECONDARY; font-size: 14px; text-align: center; min-height: 18px; }

.hl-continue {
  display: none; align-items: center; justify-content: center; gap: 8px;
  width: 100%; max-width: 420px; min-height: 52px; border: none; cursor: pointer;
  background: $TEAL; color: #ffffff; border-radius: $RADIUS_CARD;
  font-size: 18px; font-weight: 700; margin-top: 4px;
  box-shadow: 0 10px 22px rgba(14, 107, 90, 0.28);
}
"""
).substitute(
    CARD_BG=theme.CARD_BG,
    BORDER=theme.BORDER,
    TEAL=theme.TEAL,
    TEAL_TINT=theme.TEAL_TINT,
    ORANGE=theme.ORANGE,
    TEXT_MAIN=theme.TEXT_MAIN,
    TEXT_SECONDARY=theme.TEXT_SECONDARY,
    RADIUS_CARD=theme.RADIUS_CARD,
)

# Client-side recognition. __SERVER_MODE__ is replaced per-request (see listen()).
# Braces are JS, so this is a plain string (not an f-string); MIC_SVG injected too.
_LISTEN_JS = (
    """
(function () {
  const SERVER_MODE = __SERVER_MODE__;   // true when the Sarvam key is set
  const MAX_SECONDS = 30;
  const MIC_SVG = '__MIC_SVG__';

  let lang = '__ENTRY_LANG__';  // app-wide default (or the next-entry override)
  let detectedLang = '';        // Sarvam's detected language, server mode only
  let state = 'idle';          // idle | listening | working | done | error
  let lastTranscript = '';     // latest final transcript, for the continue button
  let seconds = 0;
  let timerId = null;
  let recognition = null;
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];

  function $(sel) { return document.querySelector(sel); }
  function fmt(s) {
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function hasWebSpeech() {
    return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
  }

  function setStatus(t) { const e = $('.hl-status'); if (e) e.textContent = t; }
  function setTimer()   { const e = $('.hl-timer'); if (e) e.textContent = fmt(seconds) + ' / ' + fmt(MAX_SECONDS); }
  function setWave(on)  { const e = $('.hl-wave'); if (e) e.classList.toggle('active', on); }
  function setFinal(t)  { const e = $('.hl-final'); if (e) e.textContent = t; }
  function setInterim(t){ const e = $('.hl-interim'); if (e) e.textContent = t; }

  function startTimer() {
    seconds = 0; setTimer();
    timerId = setInterval(function () {
      seconds += 1; setTimer();
      if (seconds >= MAX_SECONDS) { stop(); }
    }, 1000);
  }
  function stopTimer() { if (timerId) { clearInterval(timerId); timerId = null; } }

  function showStop() {
    const btn = $('.hl-action');
    btn.disabled = false;
    btn.classList.remove('mic'); btn.classList.add('stop');
    btn.innerHTML = '<span class="hl-stop-square"></span>';
    $('.hl-action-caption').textContent = 'Ho gaya';
    $('.hl-action-sub').textContent = 'Chup hone par apne aap ruk jayega';
  }
  function showRetry() {
    const btn = $('.hl-action');
    btn.disabled = false;
    btn.classList.remove('stop'); btn.classList.add('mic');
    btn.innerHTML = MIC_SVG;
    $('.hl-action-caption').textContent = 'Phir se boliye';
    $('.hl-action-sub').textContent = '';
  }

  function showContinue(on) {
    const e = $('.hl-continue');
    if (e) { e.style.display = on ? 'inline-flex' : 'none'; }
  }

  function toDone(text) {
    state = 'done';
    stopTimer(); setWave(false); setInterim('');
    const clean = (text || '').trim();
    lastTranscript = clean;
    setFinal(clean);
    setStatus(clean ? 'Ho gaya' : 'Kuch sunai nahi diya');
    if (!clean) { $('.hl-card-label').textContent = 'AAPNE KAHA'; }
    showRetry();
    showContinue(!!clean);   // only offer "continue" when we actually heard something
  }

  function toError(msg) {
    state = 'error';
    stopTimer(); setWave(false); setInterim('');
    setStatus(msg);
    showRetry();
  }

  // ---- default path: browser Web Speech API ----
  function startWebSpeech() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SR();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    let collected = '';

    recognition.onresult = function (e) {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) { collected += r[0].transcript; }
        else { interim += r[0].transcript; }
      }
      setFinal(collected);
      setInterim(interim);
    };
    recognition.onerror = function (e) {
      if (e.error === 'no-speech' || e.error === 'aborted') { return; }
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        toError('Mic ki permission nahi mili. Browser settings mein allow karein.');
        return;
      }
      toError('Sun nahi paaye. Phir se try karein.');
    };
    recognition.onend = function () {
      if (state === 'listening') { toDone(collected); }
    };

    try {
      recognition.start();
      state = 'listening';
      setStatus('Sun rahe hain…');
      setWave(true); startTimer(); showStop();
    } catch (err) {
      toError('Shuru nahi hua. Phir se try karein.');
    }
  }

  // ---- optional path: record + send to the server (Sarvam) ----
  function stopTracks() {
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  async function startServer() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toError('Is browser mein recording support nahi hai.');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      toError('Mic ki permission nahi mili. Browser settings mein allow karein.');
      return;
    }
    chunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = function (e) { if (e.data.size) { chunks.push(e.data); } };
    mediaRecorder.onstop = function () { stopTracks(); sendToServer(); };
    mediaRecorder.start();
    state = 'listening';
    setStatus('Sun rahe hain…');
    setWave(true); startTimer(); showStop();
  }

  async function sendToServer() {
    state = 'working';
    stopTimer(); setWave(false);
    setStatus('Likh rahe hain…');
    const btn = $('.hl-action'); if (btn) { btn.disabled = true; }

    const type = (mediaRecorder && mediaRecorder.mimeType) || 'audio/webm';
    const ext = type.indexOf('ogg') >= 0 ? '.ogg'
              : (type.indexOf('mp4') >= 0 ? '.mp4' : '.webm');
    const blob = new Blob(chunks, { type: type });
    const fd = new FormData();
    fd.append('file', blob, 'audio' + ext);

    try {
      const resp = await fetch('/api/transcribe', { method: 'POST', body: fd });
      const data = await resp.json();
      if (!resp.ok) { toError(data.error || 'Transcribe nahi ho paaya.'); }
      else { detectedLang = data.language || ''; toDone(data.transcript || ''); }
    } catch (err) {
      toError('Server se baat nahi ho paayi.');
    }
    mediaRecorder = null;
  }

  // ---- shared controls ----
  function stop() {
    if (state !== 'listening') { return; }
    if (recognition) { try { recognition.stop(); } catch (e) {} }
    else if (mediaRecorder) { try { mediaRecorder.stop(); } catch (e) {} }
  }

  window.hlAction = function () {
    if (state === 'working') { return; }
    if (state === 'listening') { stop(); } else { hlStart(); }
  };

  function hlStart() {
    setFinal(''); setInterim(''); showContinue(false);
    if (SERVER_MODE) { startServer(); }
    else if (hasWebSpeech()) { startWebSpeech(); }
    else {
      toError('Is browser mein voice support nahi hai. Chrome kholein ya Sarvam key set karein.');
    }
  }

  window.hlInit = function () {
    const btn = $('.hl-action');
    if (btn) { btn.addEventListener('click', window.hlAction); }
    const cont = $('.hl-continue');
    if (cont) {
      cont.addEventListener('click', function () {
        if (lastTranscript) {
          // Server mode: use Sarvam's detected language; otherwise the language
          // the browser listened in. The confirm screen reads back in it.
          const entryLang = SERVER_MODE ? (detectedLang || lang) : lang;
          window.location.href = '/confirm?t=' + encodeURIComponent(lastTranscript)
            + '&lang=' + encodeURIComponent(entryLang);
        }
      });
    }
    if (!SERVER_MODE && !hasWebSpeech()) {
      toError('Is browser mein voice support nahi hai. Chrome kholein ya Sarvam key set karein.');
      return;
    }
    hlStart();   // auto-start: the user already tapped the mic to get here
  };
})();
"""
).replace("__MIC_SVG__", _MIC_SVG.replace("'", "\\'"))


@app.post("/api/transcribe")
async def api_transcribe(file: UploadFile = File(...)):
    """Optional server STT. Degrades gracefully: never raises to the client."""
    if not stt.server_stt_enabled():
        return JSONResponse({"error": "Key not set"}, status_code=400)

    audio = await file.read()
    suffix = os.path.splitext(file.filename or "")[1] or ".webm"
    try:
        # Off the event loop, with a hard 30s cap so the request can't hang.
        transcript, lang_code = await asyncio.wait_for(
            run_in_threadpool(stt.transcribe, audio, suffix),
            timeout=EXTRACT_TIMEOUT_S,
        )
    except asyncio.TimeoutError:
        return JSONResponse(
            {"error": "Transcribe mein zyada waqt lag gaya. Phir se try karein."},
            status_code=504,
        )
    except Exception as exc:  # noqa: BLE001 — surface a short message, never crash
        return JSONResponse({"error": str(exc)}, status_code=502)
    # Normalise to one of our three languages; anything else -> the default, so
    # the readback never ends up in a language the UI doesn't speak.
    norm = language.normalize(lang_code) or language.default_language()
    return {"transcript": transcript, "language": norm}


@ui.page("/listen")
async def listen():
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )
    ui.add_head_html(f"<style>{_LISTEN_CSS}</style>")

    server_mode = stt.server_stt_enabled()
    # The language this entry listens + reads back in. Server mode auto-detects,
    # so we only need the default as a fallback; browser mode uses the chosen one
    # (the Settings default, or the one-time home-chip override).
    entry_lang = language.next_entry_language()

    with ui.column().classes("w-full max-w-md mx-auto hl-wrap").style(
        "padding:20px; gap:22px"
    ):
        # Top row: close (left), language pill (right). The picker is gone — the
        # language is set app-wide in Settings; here the pill just shows it.
        with ui.row().classes("w-full items-center justify-between no-wrap"):
            ui.html(_CLOSE_SVG).classes("hl-close").on(
                "click", lambda: ui.navigate.to("/")
            )
            with ui.element("div").classes("hl-pill static"):
                if server_mode:
                    # Sarvam auto-detects the language (code-mixed).
                    ui.label("Auto").classes("hl-lang-text")
                else:
                    ui.label(language.label_for(entry_lang)).classes("hl-lang-text")

        # Status + timer.
        with ui.column().classes("w-full items-center").style("gap:6px"):
            ui.html('<div class="hl-status">Taiyaar…</div>')
            ui.html('<div class="hl-timer">0:00 / 0:30</div>')

        # Waveform (CSS-animated while listening).
        ui.html('<div class="hl-wave">' + "<span></span>" * 13 + "</div>")

        # Transcript card. Final text is dark, interim (live) text is grey.
        ui.html(
            '<div class="hl-card">'
            '<div class="hl-card-label">AAPNE KAHA</div>'
            '<div class="hl-text">'
            '<span class="hl-final"></span><span class="hl-interim"></span>'
            "</div></div>"
        ).classes("w-full")

        # Push the control to the bottom.
        ui.element("div").style("flex:1; min-height:12px")

        # Action button + captions (fully driven by the client script).
        with ui.column().classes("w-full items-center").style(
            "gap:10px; padding-bottom:16px"
        ):
            ui.html(
                '<button class="hl-action stop" type="button">'
                '<span class="hl-stop-square"></span></button>'
            )
            ui.html('<div class="hl-action-caption">Ho gaya</div>')
            ui.html(
                '<div class="hl-action-sub">'
                "Chup hone par apne aap ruk jayega</div>"
            )
            # Shown by the client once a transcript is ready — go to confirm.
            ui.html(
                '<button class="hl-continue" type="button">'
                "Aage badhein →</button>"
            ).classes("w-full")

    js = _LISTEN_JS.replace(
        "__SERVER_MODE__", "true" if server_mode else "false"
    ).replace("__ENTRY_LANG__", entry_lang)
    ui.add_body_html(f"<script>{js}</script>")

    # Run once the browser is connected, so the elements and script both exist.
    await ui.context.client.connected()
    ui.run_javascript("window.hlInit && window.hlInit()")


# ---------------------------------------------------------------------------
# Confirm screen (prompt 3): transcript -> extracted fields -> confirm -> save.
#
# The LLM (sarvam-105b) extracts fields only; every rupee shown here is computed
# in Python. The user hears a spoken summary, can edit ("Badlo"), then saves
# ("Haan, save karo"). With no key we fall back to sample entries.
# ---------------------------------------------------------------------------

_MODE_OPTIONS = {"cash": "Cash", "upi": "UPI", "bank": "Bank transfer", "card": "Card"}
_CATEGORY_OPTIONS = {"labor": "Labour", "delivery": "Delivery", "other": "Other"}
_INTENT_TITLE = {
    "order": "Naya order",
    "payment": "Payment",
    "purchase": "Kharidari",
    "expense": "Kharcha",
}


def _log_attempts(
    transcript: str, result: "extract.ExtractResult", lang: str = "hi-IN"
) -> None:
    """Record every extraction attempt (incl. retries) in the entry log."""
    with get_session() as session:
        if not result.attempts:
            session.add(
                EntryLog(
                    transcript=transcript, extracted=None, model=result.model,
                    language=lang,
                )
            )
        for attempt in result.attempts:
            extracted = attempt.data or {
                "error": attempt.error,
                "raw": (attempt.raw or "")[:1000],
            }
            session.add(
                EntryLog(
                    transcript=transcript, extracted=extracted, model=result.model,
                    language=lang,
                )
            )
        session.commit()


def _state_from_entry(entry) -> dict:
    """Flatten a pydantic entry into a plain, editable dict for the UI."""
    if isinstance(entry, extract.NewOrder):
        return {
            "intent": "order",
            "customer": entry.customer or "",
            "product": entry.product or "",
            "quantity": entry.quantity or 1,
            # Keep None (not 0) when a figure wasn't said, so Python can tell a
            # missing price from a real zero and reconcile unit price vs total.
            "unit_price": entry.unit_price,
            "total": entry.total,
            "advance": entry.advance or 0,
            "payment_mode": entry.payment_mode or "cash",
            "delivery_date": entry.delivery_date.isoformat() if entry.delivery_date else "",
            "custom_add": ", ".join(entry.customizations_add),
            "custom_remove": ", ".join(entry.customizations_remove),
        }
    if isinstance(entry, extract.PaymentEntry):
        return {
            "intent": "payment",
            "customer": entry.customer or "",
            "amount": entry.amount or 0,
            "direction": entry.direction or "in",
            "mode": entry.mode or "cash",
        }
    if isinstance(entry, extract.ExpenseEntry):
        return {
            "intent": "expense",
            "amount": entry.amount or 0,
            "category": entry.category or "other",
            "mode": entry.mode or "cash",
            "note": entry.note or "",
        }
    return {
        "intent": "purchase",
        "item": entry.item or "",
        "quantity": entry.quantity or 1,
        "unit": entry.unit or "",
        "cost": entry.cost or 0,
    }


def _entry_from_state(state: dict):
    """Rebuild a pydantic entry from the (possibly edited) UI dict, for saving."""
    intent = state["intent"]
    if intent == "order":
        entry = extract.NewOrder(
            customer=state["customer"] or None,
            product=state["product"] or None,
            quantity=int(state["quantity"] or 1),
            unit_price=_num_or_none(state.get("unit_price")),
            total=_num_or_none(state.get("total")),
            advance=float(state["advance"] or 0),
            payment_mode=state["payment_mode"] or None,
            customizations_add=_split(state["custom_add"]),
            customizations_remove=_split(state["custom_remove"]),
            delivery=state["delivery_date"] or None,
        )
        entry.delivery_date = extract.parse_delivery(state["delivery_date"])
        return entry
    if intent == "payment":
        return extract.PaymentEntry(
            customer=state["customer"] or None,
            amount=float(state["amount"] or 0),
            direction=state["direction"],
            mode=state["mode"] or None,
        )
    if intent == "expense":
        return extract.ExpenseEntry(
            amount=float(state["amount"] or 0),
            category=state["category"] or "other",
            mode=state["mode"] or None,
            note=state["note"] or None,
        )
    return extract.PurchaseEntry(
        item=state["item"] or None,
        quantity=float(state["quantity"] or 1),
        unit=state["unit"] or None,
        cost=float(state["cost"] or 0),
    )


def _split(text: str) -> list:
    return [p.strip() for p in (text or "").split(",") if p.strip()]


def _num_or_none(v):
    """A float from a number field, or None when it's blank/zero — so a missing
    unit price / total stays missing instead of becoming a real 0."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f > 0 else None


# Client-side read-aloud. Picks a voice matching the entry's language after the
# browser's `voiceschanged` event; if no Marathi voice is installed, falls back
# to a Hindi voice. Defined once per confirm page (see confirm()).
_SPEAK_JS = """
window.hlSpeak = function (text, lang) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) { return; }
    let spoken = false;
    function pick(voices) {
      let v = voices.find(function (x) { return x.lang === lang; });
      if (v) { return v; }
      const base = (lang || '').split('-')[0].toLowerCase();
      v = voices.find(function (x) { return x.lang && x.lang.toLowerCase().indexOf(base) === 0; });
      if (v) { return v; }
      if (base === 'mr') {   // no Marathi voice installed -> fall back to Hindi
        v = voices.find(function (x) { return x.lang && x.lang.toLowerCase().indexOf('hi') === 0; });
        if (v) { return v; }
      }
      return null;
    }
    function go() {
      if (spoken) { return; }
      spoken = true;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang || 'hi-IN';
      u.rate = 0.95;
      const v = pick(synth.getVoices() || []);
      if (v) { u.voice = v; u.lang = v.lang || u.lang; }
      else if ((lang || '').indexOf('mr') === 0) { u.lang = 'hi-IN'; }  // marathi -> hindi
      synth.speak(u);
    }
    const voices = synth.getVoices();
    if (voices && voices.length) { go(); return; }
    synth.addEventListener('voiceschanged', go, { once: true });
    setTimeout(go, 400);   // some browsers never fire voiceschanged
  } catch (e) {}
};
"""


def _speak(text: str, lang: str = "hi-IN") -> None:
    """Read the summary aloud in the entry's language (browser speech synthesis)."""
    ui.run_javascript(
        f"window.hlSpeak && window.hlSpeak({json.dumps(text)}, {json.dumps(lang)})"
    )


def _confirm_header(title: str) -> None:
    with ui.row().classes("w-full items-center no-wrap").style("gap:12px"):
        ui.html(_CLOSE_SVG).classes("hl-close").on("click", lambda: ui.navigate.to("/"))
        ui.label(title).style(
            f"color:{theme.TEXT_MAIN}; font-size:26px; font-weight:700"
        )


def _view_row(label: str, value: str) -> None:
    with ui.row().classes("w-full items-center justify-between no-wrap").style(
        f"padding:11px 0; border-bottom:1px solid {theme.BORDER}; gap:12px"
    ):
        ui.label(label).style(f"color:{theme.TEXT_SECONDARY}; font-size:15px")
        ui.label(value or "—").style(
            f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:600; text-align:right"
        )


def _sample_buttons() -> None:
    ui.label("Sample se try karein:").style(
        f"color:{theme.TEXT_SECONDARY}; font-size:15px; margin-top:6px"
    )
    with ui.column().classes("w-full").style("gap:10px"):
        for s in sample_data.list_samples():
            ui.button(
                s["label"],
                on_click=lambda sid=s["id"]: ui.navigate.to(f"/confirm?sample={sid}"),
            ).props("unelevated").classes("w-full").style(
                f"background:{theme.CARD_BG}; color:{theme.TEAL}; height:52px;"
                f"border:1px solid {theme.BORDER}; border-radius:{theme.RADIUS_ROW};"
                "font-weight:600; font-size:16px"
            )


# How long the Sarvam extraction may take before we give up and show an error.
EXTRACT_TIMEOUT_S = 30


# ---------------------------------------------------------------------------
# Voice corrections on the Confirm screen.
#
# "Bolkar badlo" captures one spoken reply in the browser (Web Speech API, or
# Sarvam STT when a key is set), then:
#   - "haan / sahi hai / ho / yes"  -> save (Python keyword match, no key)
#   - a bare "nahi"                 -> ask "Kya badalna hai?"
#   - anything with detail          -> Sarvam returns only the changed fields,
#                                      Python merges + recomputes, card read back
# and asks for any still-missing required field, one question at a time.
# ---------------------------------------------------------------------------

# Pulsing mic for the "Jawab boliye" state (auto-listen blocked by the browser).
_CONFIRM_CSS = """
@keyframes hlpulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.14); opacity: 0.7; } }
.hl-pulse { animation: hlpulse 1.1s ease-in-out infinite; }
"""

# Speaks an optional question, then captures ONE reply. Resolves a Promise with
# {transcript} or {error}. Web Speech by default; records + POSTs to Sarvam when
# Web Speech is absent and a key is set (allowServer).
_CONFIRM_VOICE_JS = """
window.hlAskAndListen = function (question, lang, allowServer) {
  return new Promise(function (resolve) {
    var finished = false, listenStarted = false;
    function done(obj) { if (finished) return; finished = true; resolve(obj); }
    function hasWebSpeech() { return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window; }

    function webSpeech() {
      var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      var rec = new SR();
      rec.lang = lang || 'hi-IN';
      rec.continuous = false; rec.interimResults = false;
      var got = '';
      rec.onresult = function (e) {
        for (var i = 0; i < e.results.length; i++) {
          if (e.results[i].isFinal) { got += e.results[i][0].transcript; }
        }
      };
      rec.onerror = function (e) {
        if (e.error === 'no-speech' || e.error === 'aborted') { return; }
        done({ error: e.error || 'speech-error' });
      };
      rec.onend = function () { done({ transcript: got }); };
      try { rec.start(); } catch (err) { done({ error: 'start-failed' }); return; }
      setTimeout(function () { try { rec.stop(); } catch (e) {} }, 15000);
    }

    function server() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { done({ error: 'no-mic' }); return; }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var chunks = [], mr = new MediaRecorder(stream);
        mr.ondataavailable = function (e) { if (e.data.size) { chunks.push(e.data); } };
        mr.onstop = function () {
          stream.getTracks().forEach(function (t) { t.stop(); });
          var type = mr.mimeType || 'audio/webm';
          var ext = type.indexOf('ogg') >= 0 ? '.ogg' : (type.indexOf('mp4') >= 0 ? '.mp4' : '.webm');
          var fd = new FormData();
          fd.append('file', new Blob(chunks, { type: type }), 'audio' + ext);
          fetch('/api/transcribe', { method: 'POST', body: fd })
            .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
            .then(function (x) { done(x.ok ? { transcript: x.d.transcript || '', language: x.d.language || '' } : { error: x.d.error || 'stt-failed' }); })
            .catch(function () { done({ error: 'network' }); });
        };
        try { mr.start(); } catch (e) { done({ error: 'start-failed' }); return; }
        setTimeout(function () { try { mr.stop(); } catch (e) {} }, 6000);
      }).catch(function () { done({ error: 'not-allowed' }); });
    }

    function startListen() {
      if (listenStarted) return; listenStarted = true;
      if (hasWebSpeech()) { webSpeech(); }
      else if (allowServer) { server(); }
      else { done({ error: 'no-speech-api' }); }
    }

    if (question) {
      try {
        var synth = window.speechSynthesis;
        if (synth) {
          synth.cancel();
          var u = new SpeechSynthesisUtterance(question);
          u.lang = lang || 'hi-IN'; u.rate = 0.95;
          u.onend = function () { setTimeout(startListen, 150); };
          u.onerror = function () { startListen(); };
          synth.speak(u);
          setTimeout(startListen, 7000);   // safety: if onend never fires
        } else { startListen(); }
      } catch (e) { startListen(); }
    } else {
      startListen();
    }
  });
};
"""

# Short words that mean "yes" / "no" across Hindi, Marathi and English.
_YES_WORDS = {
    "haan", "han", "haa", "ha", "sahi", "theek", "thik", "thigh", "ok", "okay",
    "yes", "yep", "ho", "hoy", "bilkul", "done", "save", "karo", "karado", "barabar",
}
_NO_WORDS = {"nahi", "nahin", "nai", "no", "nope", "galat", "nako", "chuk"}


def _classify_reply(text: str) -> str:
    """Classify a spoken reply: 'yes' | 'no' | 'correction' | 'empty'."""
    s = (text or "").strip().lower()
    if not s:
        return "empty"
    cleaned = "".join(c if (c.isalnum() or c.isspace()) else " " for c in s)
    words = cleaned.split()
    if not words:
        return "empty"
    wordset = set(words)
    has_no = bool(wordset & _NO_WORDS)
    has_yes = bool(wordset & _YES_WORDS)
    has_number = any(c.isdigit() for c in cleaned)
    # A bare negation (no other detail) -> "no" (ask what to change).
    if has_no and not has_yes and not has_number and len(words) <= 2:
        return "no"
    # A short affirmation with no negation / numbers -> "yes".
    if has_yes and not has_no and not has_number and len(words) <= 3:
        return "yes"
    return "correction"


def _next_missing_question(state: dict) -> Optional[str]:
    """The next required field that's still missing, as a spoken question — or
    None when the entry has everything it needs. One question at a time."""
    intent = state["intent"]
    if intent == "order":
        if not (state.get("customer") or "").strip():
            return "Kiska order hai?"
        if int(state.get("quantity") or 0) <= 0:
            return "Kitne hamper?"
        amounts = calc.order_amounts(
            state["quantity"], state.get("unit_price"),
            state.get("total"), state["advance"],
        )
        if amounts["status"] == "conflict":
            return "Poora total kitne ka hai?"
        if amounts["status"] == "missing":
            return "Per hamper kitne ka?"
        if (state.get("advance") or 0) > 0 and not (state.get("payment_mode") or "").strip():
            return "Advance kaise aaya, cash ya UPI?"
    elif intent == "payment":
        if not (state.get("customer") or "").strip():
            return "Kiska payment hai?"
        if (state.get("amount") or 0) <= 0:
            return "Kitne rupaye?"
        if not (state.get("mode") or "").strip():
            return "Paise kaise aaye, cash ya UPI?"
    elif intent == "expense":
        if (state.get("amount") or 0) <= 0:
            return "Kitne rupaye kharch hue?"
        if not (state.get("mode") or "").strip():
            return "Kaise diya, cash ya UPI?"
    else:  # purchase
        if not (state.get("item") or "").strip():
            return "Kya khareeda?"
        if (state.get("cost") or 0) <= 0:
            return "Kitne ka khareeda?"
    return None


def _apply_correction(state: dict, corr: dict) -> None:
    """Merge Sarvam's changed-fields dict into `state` (Python), re-validating
    through the same coercers the extraction uses. Order price/total swap so the
    one the user just said wins; totals/balance are recomputed when rendered."""
    base = _entry_from_state(state)
    merged = base.model_dump(mode="json")
    for key, value in corr.items():
        if value is not None:            # null = "no change" (keep required fields)
            merged[key] = value
    if state["intent"] == "order":
        # Whichever price the user just gave wins; clear the other.
        if corr.get("unit_price") not in (None, ""):
            merged["total"] = None
        elif corr.get("total") not in (None, ""):
            merged["unit_price"] = None
    new_entry = extract.entry_from_dict(merged)
    new_state = _state_from_entry(new_entry)
    new_state["language"] = state.get("language")
    state.clear()
    state.update(new_state)


async def _ask_and_listen(question: str, lang: str, server_mode: bool) -> dict:
    """Speak an optional question, then capture one spoken reply in the browser.
    Returns {'transcript': ...} or {'error': ...}."""
    try:
        res = await ui.run_javascript(
            "return await window.hlAskAndListen("
            f"{json.dumps(question or '')}, {json.dumps(lang)}, "
            f"{str(bool(server_mode)).lower()})",
            timeout=45,
        )
    except Exception as exc:  # noqa: BLE001 - never crash the page over the mic
        return {"error": f"js:{exc}"}
    return res if isinstance(res, dict) else {"error": "no-result"}


def _render_message(
    container, title: str, message: str, with_samples: bool = True
) -> None:
    """Fill `container` with a titled message + optional sample buttons."""
    container.clear()
    with container:
        _confirm_header(title)
        with ui.card().classes("w-full").style(
            f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
            f"box-shadow:{CARD_SHADOW}; border:none; padding:22px; gap:10px"
        ):
            ui.label(message).style(
                f"color:{theme.TEXT_MAIN}; font-size:17px; font-weight:600"
            )
        ui.button(
            "Phir se boliye", on_click=lambda: ui.navigate.to("/listen")
        ).props("unelevated").classes("w-full").style(
            f"background:{theme.TEAL}; color:#ffffff; height:52px;"
            f"border-radius:{theme.RADIUS_ROW}; font-weight:700; font-size:17px"
        )
        if with_samples:
            _sample_buttons()


def _render_loading(container, message: str = "Samajh rahe hain…") -> None:
    """Instant loading state: a spinner + status while extraction runs.

    No network happens during page build, so the confirm page is served
    immediately and the Sarvam call runs in the background once connected.
    """
    container.clear()
    with container:
        _confirm_header("Nayi entry")
        with ui.column().classes("w-full items-center").style(
            "gap:16px; padding:56px 0"
        ):
            ui.spinner(size="3em").style(f"color:{theme.TEAL}")
            ui.label(message).style(
                f"color:{theme.TEXT_MAIN}; font-size:22px; font-weight:700"
            )
            ui.label("Sarvam aapki baat samajh raha hai…").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:15px"
            )


def _render_extract_error(
    container, box: dict, entry_lang: str, message: str
) -> None:
    """Extraction failed or timed out: a clear error, with retry + edit-transcript.

    The transcript lives in `box`, so editing it and retrying re-runs the
    extraction on the corrected text.
    """
    container.clear()
    edit_state = {"open": False}

    async def _retry() -> None:
        await _run_extraction(container, box, entry_lang)

    with container:
        _confirm_header("Samajh nahi aaya")

        with ui.row().classes("w-full items-center no-wrap").style("gap:8px"):
            ui.icon("hearing").style(f"color:{theme.TEXT_SECONDARY}; font-size:18px")
            ui.label(box.get("transcript") or "—").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:14px; font-style:italic"
            )

        with ui.card().classes("w-full").style(
            f"background:{theme.ORANGE_TINT}; border-radius:{theme.RADIUS_CARD};"
            "box-shadow:none; border:none; padding:18px"
        ):
            with ui.row().classes("w-full items-center no-wrap").style("gap:10px"):
                ui.icon("error_outline").style(
                    f"color:{theme.ORANGE}; font-size:22px; flex:none"
                )
                ui.label(message).style(
                    f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:600"
                )

        def _toggle() -> None:
            edit_state["open"] = not edit_state["open"]
            _edit_area.refresh()

        @ui.refreshable
        def _edit_area() -> None:
            if not edit_state["open"]:
                return
            ui.label("Transcript theek karein, phir try karein:").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:14px; margin-top:4px"
            )
            ui.textarea(value=box.get("transcript") or "").bind_value(
                box, "transcript"
            ).props("outlined autogrow").classes("w-full")

        _edit_area()

        with ui.column().classes("w-full").style("gap:12px"):
            ui.button("Phir se try karein", on_click=_retry).props(
                "unelevated"
            ).classes("w-full").style(
                f"background:{theme.TEAL}; color:#ffffff; height:54px;"
                f"border-radius:{theme.RADIUS_ROW}; font-weight:700; font-size:18px"
            )
            ui.button("Transcript badlein", on_click=_toggle).props(
                "unelevated"
            ).classes("w-full").style(
                f"background:{theme.CARD_BG}; color:{theme.ORANGE}; height:50px;"
                f"border:1px solid {theme.BORDER}; border-radius:{theme.RADIUS_ROW};"
                "font-weight:700; font-size:16px"
            )


def _render_confirm(container, entry, transcript: str, entry_lang: str) -> None:
    """Replace the loading state with the real confirm card + spoken read-back.

    Every rupee shown is recomputed in Python from `state`; the model only gave
    us the fields. Edits ("Badlo") and save ("Haan, save karo") live here.
    """
    container.clear()
    state = _state_from_entry(entry)
    state["language"] = entry_lang  # drives the spoken readback below
    ui_state = {"editing": False}

    with container:
        _confirm_header(_INTENT_TITLE.get(state["intent"], "Confirm"))

        # What the app heard.
        with ui.row().classes("w-full items-center no-wrap").style("gap:8px"):
            ui.icon("hearing").style(f"color:{theme.TEXT_SECONDARY}; font-size:18px")
            ui.label(transcript).style(
                f"color:{theme.TEXT_SECONDARY}; font-size:14px; font-style:italic"
            )

        @ui.refreshable
        def card() -> None:
            editing = ui_state["editing"]
            # Reconcile unit price vs total in Python (orders only).
            amounts = (
                calc.order_amounts(
                    state["quantity"], state.get("unit_price"),
                    state.get("total"), state["advance"],
                )
                if state["intent"] == "order"
                else None
            )
            with ui.card().classes("w-full").style(
                f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
                f"box-shadow:{CARD_SHADOW}; border:none; padding:20px; gap:4px"
            ):
                if state["intent"] == "order":
                    _order_fields(state, editing, amounts)
                elif state["intent"] == "payment":
                    _payment_fields(state, editing)
                elif state["intent"] == "expense":
                    _expense_fields(state, editing)
                else:
                    _purchase_fields(state, editing)

            # Money picture (orders only), shown in view mode; a conflict choice
            # re-runs the reconciliation via card.refresh.
            if state["intent"] == "order" and not editing:
                _order_totals_card(state, amounts, card.refresh)

        card()

        # Replay the spoken summary on demand.
        ui.button(
            "🔊 Dobara suno",
            on_click=lambda: _speak(readback.spoken_summary(state), state["language"]),
        ).props("flat").style(
            f"color:{theme.TEAL}; font-weight:600; align-self:flex-start"
        )

        # Voice-correction state (the "Bolkar badlo" loop below drives it).
        server_mode = stt.server_stt_enabled()
        vstate = {"mode": "idle", "text": "", "resume_q": ""}
        voice_ui = {"busy": False}

        @ui.refreshable
        def actions() -> None:
            if ui_state["editing"]:
                ui.button("Theek hai", on_click=_done_editing).props(
                    "unelevated"
                ).classes("w-full").style(
                    f"background:{theme.TEAL}; color:#ffffff; height:54px;"
                    f"border-radius:{theme.RADIUS_ROW}; font-weight:700; font-size:18px"
                )
                return
            with ui.column().classes("w-full").style("gap:12px"):
                ui.button("Haan, save karo", on_click=_save).props(
                    "unelevated"
                ).classes("w-full").style(
                    f"background:{theme.TEAL}; color:#ffffff; height:56px;"
                    f"border-radius:{theme.RADIUS_ROW}; font-weight:700; font-size:19px;"
                    "box-shadow:0 10px 22px rgba(14, 107, 90, 0.28)"
                )
                # Primary edit path is now voice.
                ui.button("🎤 Bolkar badlo", on_click=lambda: _run_voice()).props(
                    "unelevated"
                ).classes("w-full").style(
                    f"background:{theme.CARD_BG}; color:{theme.ORANGE}; height:52px;"
                    f"border:1px solid {theme.ORANGE}; border-radius:{theme.RADIUS_ROW};"
                    "font-weight:700; font-size:17px"
                )
                # Text fields kept as a smaller fallback.
                ui.button("Type karke badlein", on_click=_edit).props("flat").style(
                    f"color:{theme.TEXT_SECONDARY}; font-weight:600; font-size:14px;"
                    "align-self:center"
                )

        @ui.refreshable
        def voice_status() -> None:
            mode = vstate["mode"]
            if mode == "listening":
                with ui.column().classes("w-full items-center").style(
                    "gap:8px; padding-top:4px"
                ):
                    ui.icon("mic").classes("hl-pulse").style(
                        f"color:{theme.TEAL}; font-size:44px"
                    )
                    ui.label(vstate.get("text") or "Sun rahe hain…").style(
                        f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:700;"
                        "text-align:center"
                    )
            elif mode == "blocked":
                with ui.column().classes("w-full items-center").style(
                    "gap:8px; padding-top:4px"
                ):
                    ui.button(
                        icon="mic",
                        on_click=lambda: _run_voice(vstate.get("resume_q") or None),
                    ).props("round unelevated size=lg").classes("hl-pulse").style(
                        f"background:{theme.TEAL}; color:#ffffff;"
                        "width:72px; height:72px"
                    )
                    ui.label(vstate.get("text") or "Jawab boliye").style(
                        f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:700;"
                        "text-align:center"
                    )

        def _edit() -> None:
            ui_state["editing"] = True
            card.refresh()
            actions.refresh()

        def _done_editing() -> None:
            ui_state["editing"] = False
            card.refresh()
            actions.refresh()
            _speak(readback.spoken_summary(state), state["language"])

        def _save() -> None:
            # Orders: reconcile unit price vs total first (Python), and don't
            # save while it's ambiguous — the balance must be unambiguous.
            if state["intent"] == "order":
                amounts = calc.order_amounts(
                    state["quantity"], state.get("unit_price"),
                    state.get("total"), state["advance"],
                )
                if amounts["status"] == "conflict":
                    ui.notify(
                        "Pehle total chunein — Total kaunsa sahi hai?",
                        type="warning",
                    )
                    return
                if amounts["status"] == "missing":
                    ui.notify(
                        "Pehle unit price ya total daalein.", type="warning"
                    )
                    card.refresh()  # surface the highlighted price prompt
                    return
                # Persist the resolved figures (the DB order carries unit price).
                state["unit_price"] = amounts["unit_price"]
                state["total"] = amounts["total"]
            try:
                final = _entry_from_state(state)
                with get_session() as session:
                    if state["intent"] == "order":
                        msg = save_entry.save_order(session, final)
                    elif state["intent"] == "payment":
                        msg = save_entry.save_payment(session, final)
                    elif state["intent"] == "expense":
                        msg = save_entry.save_expense(session, final)
                    else:
                        msg = save_entry.save_purchase(session, final)
            except Exception as exc:  # noqa: BLE001 - show the problem, don't crash
                ui.notify(f"Save nahi hua: {exc}", type="negative")
                return
            # The one-time language override (if any) applied to this entry; drop
            # it so the next entry falls back to the Settings default.
            language.clear_next_language()
            ui.notify(f"✓ {msg}", type="positive")
            ui.navigate.to("/")

        async def _run_voice(question: Optional[str] = None) -> None:
            """The 'Bolkar badlo' loop: listen → classify → act, asking for any
            still-missing required field one at a time. Yes saves; a bare no asks
            what to change; detail is parsed by Sarvam and merged in Python."""
            if voice_ui["busy"]:
                return
            voice_ui["busy"] = True
            lang = state["language"]
            # Start by asking for a missing field (if any), else just listen.
            pending = question if question is not None else _next_missing_question(state)
            try:
                turns = 0
                while turns < 8:
                    turns += 1
                    vstate["mode"] = "listening"
                    vstate["text"] = pending or "Sun rahe hain…"
                    voice_status.refresh()
                    res = await _ask_and_listen(pending or "", lang, server_mode)
                    vstate["mode"] = "idle"
                    voice_status.refresh()

                    err = res.get("error")
                    reply = (res.get("transcript") or "").strip()

                    if err == "no-speech-api" and not server_mode:
                        ui.notify(
                            "Is browser mein awaaz support nahi — 'Type karke badlein'.",
                            type="warning",
                        )
                        return
                    if (err and not reply) or err in ("start-failed", "not-allowed", "no-mic"):
                        # Auto-listen blocked / failed -> pulsing manual mic.
                        vstate["mode"] = "blocked"
                        vstate["text"] = pending or "Jawab boliye"
                        vstate["resume_q"] = pending or ""
                        voice_status.refresh()
                        return
                    if not reply:
                        vstate["mode"] = "blocked"
                        vstate["text"] = pending or "Phir se boliye"
                        vstate["resume_q"] = pending or ""
                        voice_status.refresh()
                        return

                    kind = _classify_reply(reply)
                    if kind == "yes":
                        nxt = _next_missing_question(state)
                        if nxt:  # can't save yet — ask for the missing field
                            pending = nxt
                            continue
                        _save()
                        return
                    if kind == "no":
                        pending = "Kya badalna hai?"
                        continue

                    # Correction with detail -> Sarvam returns only changed fields.
                    if not extract.key_configured():
                        ui.notify(
                            "Bol kar badalne ke liye Sarvam key chahiye — "
                            "'Type karke badlein' istemaal karein.",
                            type="warning",
                        )
                        return
                    try:
                        corr = await asyncio.wait_for(
                            run.io_bound(
                                extract.extract_correction, reply,
                                _entry_from_state(state).model_dump(mode="json"),
                            ),
                            timeout=EXTRACT_TIMEOUT_S,
                        )
                    except asyncio.TimeoutError:
                        ui.notify("Samajhne mein der ho gayi. Phir se boliye.", type="warning")
                        return
                    if not corr:
                        ui.notify(
                            "Samajh nahi aaya. Phir se boliye ya 'Type karke badlein'.",
                            type="warning",
                        )
                        continue

                    _apply_correction(state, corr)
                    card.refresh()
                    actions.refresh()
                    _speak(readback.spoken_summary(state), state["language"])

                    # Ask for the next missing field, if any (after the read-back).
                    nxt = _next_missing_question(state)
                    if nxt:
                        await asyncio.sleep(1.8)
                        pending = nxt
                        continue
                    return
            except Exception as exc:  # noqa: BLE001 - never crash the page
                ui.notify(f"Voice badalne mein dikkat: {exc}", type="negative")
            finally:
                voice_ui["busy"] = False
                if vstate["mode"] == "listening":
                    vstate["mode"] = "idle"
                    voice_status.refresh()

        actions()
        voice_status()

    # Speak the summary now that the card is on screen (we're already connected).
    _speak(readback.spoken_summary(state), state["language"])


async def _run_extraction(container, box: dict, entry_lang: str) -> None:
    """Run Sarvam extraction off the event loop (30s cap) and render the result.

    Shows the loading state, then the confirm card on success, or a clear error
    with retry / edit-transcript on failure or timeout.
    """
    _render_loading(container)
    transcript = (box.get("transcript") or "").strip()
    box["transcript"] = transcript
    try:
        result = await asyncio.wait_for(
            run.io_bound(extract.extract_entry, transcript),
            timeout=EXTRACT_TIMEOUT_S,
        )
    except asyncio.TimeoutError:
        _render_extract_error(
            container,
            box,
            entry_lang,
            "Sarvam ne 30 second mein jawab nahi diya. Phir se try karein.",
        )
        return
    except Exception as exc:  # noqa: BLE001 - surface a short message, never crash
        _render_extract_error(
            container, box, entry_lang, f"Kuch gadbad ho gayi: {exc}"
        )
        return

    _log_attempts(transcript, result, entry_lang)
    if result.entry is None:
        _render_extract_error(
            container,
            box,
            entry_lang,
            result.error or "Samajh nahi aaya. Phir se boliye.",
        )
        return
    _render_confirm(container, result.entry, transcript, entry_lang)


@ui.page("/confirm")
async def confirm(t: str = "", sample: str = "", lang: str = ""):
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )
    ui.add_head_html(f"<style>{_LISTEN_CSS}</style>")  # reuse .hl-close
    ui.add_head_html(f"<style>{_CONFIRM_CSS}</style>")  # .hl-pulse
    ui.add_body_html(f"<script>{_SPEAK_JS}</script>")  # defines window.hlSpeak
    ui.add_body_html(f"<script>{_CONFIRM_VOICE_JS}</script>")  # hlAskAndListen

    transcript = (t or "").strip()

    # One container we fill. Built with a loading state right away so the page is
    # served instantly and the page build never waits on the Sarvam call.
    container = ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 40px 20px; gap:18px"
    )
    _render_loading(container)

    # Everything below runs only after the browser is connected, so the network
    # work happens in the background over the websocket, not during page build.
    await ui.context.client.connected()

    default_lang = language.default_language()

    # Sample path: no network — replay a saved extraction through the same flow.
    if sample:
        entry = sample_data.sample_entry(sample)
        if entry is None:
            _render_message(container, "Confirm", "Sample nahi mila.")
            return
        s_transcript = sample_data.sample_transcript(sample) or f"Sample: {sample}"
        # Each sample carries its own language (the Marathi sample is Marathi).
        entry_lang = (
            language.normalize(sample_data.sample_language(sample)) or default_lang
        )
        _render_confirm(container, entry, s_transcript, entry_lang)
        return

    # Live extraction needs the Sarvam key; without it, fall back to samples.
    if not extract.key_configured():
        _render_message(
            container,
            "Confirm",
            "Extraction key not set — Sarvam key ke bina transcript se fields "
            "nahi nikaal sakte. Niche sample se poora flow dekhein.",
        )
        return

    # `lang` is Sarvam's detected language (server STT) or the language the
    # browser listened in; fall back to the default for anything unknown. The
    # extraction runs in the background (30s cap) and swaps the spinner for the
    # confirm card — or a clear error — when it returns.
    entry_lang = language.normalize(lang) or default_lang
    await _run_extraction(container, {"transcript": transcript}, entry_lang)


def _order_fields(state: dict, editing: bool, amounts: dict) -> None:
    if editing:
        ui.input("Customer").bind_value(state, "customer").props("outlined dense").classes("w-full")
        ui.input("Product").bind_value(state, "product").props("outlined dense").classes("w-full")
        ui.number("Quantity", min=1).bind_value(state, "quantity").props("outlined dense").classes("w-full")
        # Fill EITHER a per-item price OR a whole-order total — Python reconciles
        # them. If neither is set, highlight both and ask for one.
        missing = amounts["status"] == "missing"
        if missing:
            ui.label("Unit price ya total — ek zaroor daalein").style(
                f"color:{theme.ORANGE}; font-size:13px; font-weight:600"
            )
        price_props = "outlined dense" + (" color=deep-orange" if missing else "")
        ui.number("Unit price (₹)", min=0).bind_value(state, "unit_price").props(price_props).classes("w-full")
        ui.number("Total (₹)", min=0).bind_value(state, "total").props(price_props).classes("w-full")
        ui.number("Advance (₹)", min=0).bind_value(state, "advance").props("outlined dense").classes("w-full")
        ui.select(_MODE_OPTIONS, label="Payment mode").bind_value(state, "payment_mode").props("outlined dense").classes("w-full")
        ui.input("Delivery (YYYY-MM-DD)").bind_value(state, "delivery_date").props("outlined dense").classes("w-full")
        ui.input("Add karein").bind_value(state, "custom_add").props("outlined dense").classes("w-full")
        ui.input("Hatayein").bind_value(state, "custom_remove").props("outlined dense").classes("w-full")
        return
    # View mode: non-money fields here; the money (unit price / total / baaki,
    # or the conflict / missing prompt) is shown in the totals card below.
    _view_row("Customer", state["customer"])
    _view_row("Product", state["product"])
    _view_row("Quantity", str(int(state["quantity"] or 0)))
    _view_row("Payment mode", _MODE_OPTIONS.get(state["payment_mode"], "—"))
    if state["delivery_date"]:
        _view_row("Delivery", state["delivery_date"])
    if state["custom_add"]:
        _view_row("Add", state["custom_add"])
    if state["custom_remove"]:
        _view_row("Hatayein", state["custom_remove"])


def _payment_fields(state: dict, editing: bool) -> None:
    if editing:
        ui.input("Customer").bind_value(state, "customer").props("outlined dense").classes("w-full")
        ui.number("Amount (₹)", min=0).bind_value(state, "amount").props("outlined dense").classes("w-full")
        ui.select({"in": "Mila (in)", "out": "Diya (out)"}, label="Direction").bind_value(state, "direction").props("outlined dense").classes("w-full")
        ui.select(_MODE_OPTIONS, label="Mode").bind_value(state, "mode").props("outlined dense").classes("w-full")
        return
    _view_row("Customer", state["customer"])
    _view_row("Amount", rupee(state["amount"]))
    _view_row("Direction", "Mila (in)" if state["direction"] == "in" else "Diya (out)")
    _view_row("Mode", _MODE_OPTIONS.get(state["mode"], "—"))


def _expense_fields(state: dict, editing: bool) -> None:
    if editing:
        ui.number("Amount (₹)", min=0).bind_value(state, "amount").props("outlined dense").classes("w-full")
        ui.select(_CATEGORY_OPTIONS, label="Category").bind_value(state, "category").props("outlined dense").classes("w-full")
        ui.select(_MODE_OPTIONS, label="Mode").bind_value(state, "mode").props("outlined dense").classes("w-full")
        ui.input("Note").bind_value(state, "note").props("outlined dense").classes("w-full")
        return
    _view_row("Amount", rupee(state["amount"]))
    _view_row("Category", _CATEGORY_OPTIONS.get(state["category"], "Other"))
    _view_row("Mode", _MODE_OPTIONS.get(state["mode"], "—"))
    if state["note"]:
        _view_row("Note", state["note"])


def _purchase_fields(state: dict, editing: bool) -> None:
    if editing:
        ui.input("Item").bind_value(state, "item").props("outlined dense").classes("w-full")
        ui.number("Quantity", min=0).bind_value(state, "quantity").props("outlined dense").classes("w-full")
        ui.input("Unit (kg, dozen…)").bind_value(state, "unit").props("outlined dense").classes("w-full")
        ui.number("Cost (₹)", min=0).bind_value(state, "cost").props("outlined dense").classes("w-full")
        return
    _view_row("Item", state["item"])
    _view_row("Quantity", str(int(state["quantity"] or 0)))
    _view_row("Unit", state["unit"])
    _view_row("Cost", rupee(state["cost"]))


def _total_choice(label: str, amount: float, on_click) -> None:
    """A tappable option in the 'Total kaunsa sahi hai?' conflict card."""
    with ui.row().classes("w-full items-center justify-between no-wrap").style(
        f"background:{theme.CARD_BG}; border:1px solid {theme.ORANGE};"
        f"border-radius:{theme.RADIUS_ROW}; padding:14px 16px; gap:10px; cursor:pointer"
    ).on("click", on_click):
        with ui.column().classes("gap-0").style("min-width:0"):
            ui.label(label).style(f"color:{theme.TEXT_SECONDARY}; font-size:13px")
            ui.label(rupee(amount)).style(
                f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700"
            )
        ui.icon("radio_button_unchecked").style(
            f"color:{theme.ORANGE}; font-size:22px; flex:none"
        )


def _order_totals_card(state: dict, amounts: dict, on_change) -> None:
    """The money picture for an order: resolved totals, or a conflict / missing
    prompt. Every rupee comes from calc.order_amounts (Python)."""
    status = amounts["status"]
    qty = amounts["quantity"]

    # Conflict: unit price and total were both said but disagree — user chooses.
    if status == "conflict":
        c = amounts["conflict"]

        def _choose(total_value: float) -> None:
            state["total"] = total_value
            state["unit_price"] = (total_value / qty) if qty else total_value
            on_change()

        with ui.card().classes("w-full").style(
            f"background:{theme.ORANGE_TINT}; border-radius:{theme.RADIUS_CARD};"
            "box-shadow:none; border:none; padding:18px; gap:12px"
        ):
            ui.label("Total kaunsa sahi hai?").style(
                f"color:{theme.ORANGE}; font-size:18px; font-weight:700"
            )
            ui.label("Aapne unit price aur total dono bole, par match nahi ho rahe.").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:14px"
            )
            _total_choice(
                "Bola gaya total", c["from_total"], lambda: _choose(c["from_total"])
            )
            _total_choice(
                f"{rupee(c['unit_price'])} × {qty} hamper",
                c["from_unit_price"],
                lambda: _choose(c["from_unit_price"]),
            )
        return

    # Missing: neither unit price nor total was said — ask for one.
    if status == "missing":
        with ui.card().classes("w-full").style(
            f"background:{theme.ORANGE_TINT}; border-radius:{theme.RADIUS_CARD};"
            "box-shadow:none; border:none; padding:18px; gap:8px"
        ):
            with ui.row().classes("w-full items-center no-wrap").style("gap:10px"):
                ui.icon("error_outline").style(
                    f"color:{theme.ORANGE}; font-size:22px; flex:none"
                )
                ui.label("Price ya total batao").style(
                    f"color:{theme.ORANGE}; font-size:18px; font-weight:700"
                )
            ui.label(
                "Is order ka price abhi tak nahi hai. 'Badlo' dabaakar unit price "
                "ya total daalein."
            ).style(f"color:{theme.TEXT_SECONDARY}; font-size:14px")
        return

    # OK: the resolved money picture.
    with ui.card().classes("w-full").style(
        f"background:{theme.TEAL_TINT}; border-radius:{theme.RADIUS_CARD};"
        "box-shadow:none; border:none; padding:18px; gap:8px"
    ):
        if amounts["unit_price"] is not None:
            _totals_row("Unit price", rupee(amounts["unit_price"]), theme.TEXT_MAIN)
        _totals_row("Total", rupee(amounts["total"] or 0), theme.TEXT_MAIN)
        _totals_row("Advance", rupee(amounts["advance"]), theme.TEAL)
        _totals_row("Baaki", rupee(amounts["balance"]), theme.ORANGE, big=True)


def _totals_row(label: str, value: str, color: str, big: bool = False) -> None:
    size = "22px" if big else "16px"
    with ui.row().classes("w-full items-center justify-between no-wrap"):
        ui.label(label).style(
            f"color:{theme.TEXT_SECONDARY}; font-size:15px;"
            f"font-weight:{700 if big else 500}"
        )
        ui.label(value).style(f"color:{color}; font-size:{size}; font-weight:700")


# ---------------------------------------------------------------------------
# Orders screen (prompt 4): every order, with All / To Make / Deliver filters.
# ---------------------------------------------------------------------------

def _filter_chip(text: str, count: int, active: bool, path: str) -> None:
    bg = theme.TEXT_MAIN if active else theme.CARD_BG
    fg = "#FFFFFF" if active else theme.TEXT_MAIN
    border = "none" if active else f"1px solid {theme.BORDER}"
    ui.label(f"{text} · {count}").style(
        f"background:{bg}; color:{fg}; border:{border}; border-radius:999px;"
        "padding:10px 18px; font-size:15px; font-weight:700; cursor:pointer;"
        "white-space:nowrap"
    ).on("click", lambda p=path: ui.navigate.to(p))


def _naya_order_fab() -> None:
    """Floating 'Naya order' mic button, above the bottom nav (Orders screen)."""
    with ui.page_sticky(position="bottom-right", x_offset=18, y_offset=86):
        with ui.row().classes("items-center no-wrap").style(
            f"background:{theme.TEAL}; color:#ffffff; border-radius:999px;"
            "padding:0 24px; height:56px; gap:8px; cursor:pointer;"
            "box-shadow:0 12px 26px rgba(14, 107, 90, 0.32)"
        ).on("click", lambda: ui.navigate.to("/listen")):
            ui.icon("mic").style("color:#ffffff; font-size:22px")
            ui.label("Naya order").style(
                "color:#ffffff; font-size:17px; font-weight:700"
            )


@ui.page("/orders")
def orders_page(f: str = "all"):
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    with get_session() as session:
        data = calc.order_list(session, f)
    rows, counts = data["rows"], data["counts"]

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 120px 20px; gap:18px"
    ):
        _page_header("Orders", "search", "Search — coming soon")

        with ui.row().classes("w-full items-center").style("gap:10px; flex-wrap:wrap"):
            _filter_chip("Sab", counts["all"], f == "all", "/orders?f=all")
            _filter_chip(
                "Banana hai", counts["to_make"], f == "to_make", "/orders?f=to_make"
            )
            _filter_chip("Deliver", counts["deliver"], f == "deliver", "/orders?f=deliver")

        if not rows:
            ui.label("Is filter mein koi order nahi.").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:16px; margin-top:8px"
            )
        with ui.column().classes("w-full").style("gap:14px"):
            for row in rows:
                order_card(row)

    _naya_order_fab()
    bottom_nav("/orders")


# ---------------------------------------------------------------------------
# Pending screen (prompt 4): to-make orders, grouped by urgency, each with a
# "Deliver ho gaya" button that marks it delivered and drops it from the list.
# ---------------------------------------------------------------------------

def _pending_card(row: dict, overdue: bool, on_deliver) -> None:
    with ui.card().classes("w-full").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
        f"box-shadow:{CARD_SHADOW}; border:none; padding:18px; gap:12px"
    ):
        with ui.row().classes("w-full items-center justify-between no-wrap").style(
            "gap:10px"
        ):
            ui.label(row["customer"]).style(
                f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700"
            )
            _baaki_label(row["balance"])

        # Product × qty · delivery date (date in orange when overdue).
        date_color = theme.ORANGE if overdue else theme.TEXT_SECONDARY
        date_text = fmt_date(row["delivery_date"]) if row["delivery_date"] else "Date nahi"
        with ui.row().classes("items-center").style("gap:5px; flex-wrap:wrap"):
            ui.label(f"{row['product']} × {int(row['quantity'])} ·").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:15px"
            )
            ui.label(date_text).style(
                f"color:{date_color}; font-size:15px; font-weight:600"
            )

        if row["chips"]:
            with ui.row().classes("items-center").style("gap:8px; flex-wrap:wrap"):
                for chip in row["chips"]:
                    _custom_chip(chip)

        ui.button(
            "Deliver ho gaya",
            icon="check_circle",
            on_click=lambda oid=row["id"]: on_deliver(oid),
        ).props("unelevated").classes("w-full").style(
            f"background:{theme.TEAL_TINT}; color:{theme.TEAL}; height:48px;"
            f"border-radius:{theme.RADIUS_ROW}; font-weight:700; font-size:16px;"
            "box-shadow:none"
        )


@ui.page("/pending")
def pending_page():
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 120px 20px; gap:18px"
    ):
        _page_header("Pending")

        @ui.refreshable
        def pending_list() -> None:
            with get_session() as session:
                groups = calc.pending_groups(session)

            if not groups:
                ui.label("Sab deliver ho gaya! Koi pending order nahi. 🎉").style(
                    f"color:{theme.TEXT_SECONDARY}; font-size:16px"
                )
                return

            for group in groups:
                head_color = theme.ORANGE if group["key"] == "overdue" else theme.TEXT_MAIN
                ui.label(f"{group['label']} · {len(group['rows'])}").style(
                    f"color:{head_color}; font-size:17px; font-weight:700;"
                    "margin-top:6px"
                )
                with ui.column().classes("w-full").style("gap:14px"):
                    for row in group["rows"]:
                        _pending_card(
                            row,
                            overdue=(group["key"] == "overdue"),
                            on_deliver=_deliver,
                        )

        def _deliver(order_id: int) -> None:
            with get_session() as session:
                changed = save_entry.mark_delivered(session, order_id)
            if changed:
                ui.notify("✓ Deliver ho gaya", type="positive")
            pending_list.refresh()

        pending_list()

    bottom_nav("/pending")


# ---------------------------------------------------------------------------
# Payments screen (prompt 4): total owed + one card per customer who owes.
# ---------------------------------------------------------------------------

def _customer_balance_card(entry: dict) -> None:
    with ui.card().classes("w-full").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
        f"box-shadow:{CARD_SHADOW}; border:none; padding:18px; gap:10px"
    ):
        with ui.row().classes("w-full items-center justify-between no-wrap").style(
            "gap:10px"
        ):
            ui.label(entry["customer"]).style(
                f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700"
            )
            ui.label(rupee(entry["balance"])).style(
                f"color:{theme.ORANGE}; font-size:20px; font-weight:700"
            )
        ui.label(f"{entry['orders']} order baaki").style(
            f"color:{theme.TEXT_SECONDARY}; font-size:14px"
        )
        ui.button(
            "WhatsApp par yaad dilao",
            on_click=lambda: ui.notify("Yeh feature abhi aane wala hai", type="info"),
        ).props("unelevated").classes("w-full").style(
            f"background:{theme.CARD_BG}; color:{theme.TEAL}; height:48px;"
            f"border:1px solid {theme.TEAL}; border-radius:{theme.RADIUS_ROW};"
            "font-weight:700; font-size:15px; box-shadow:none"
        )


@ui.page("/payments")
def payments_page():
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    with get_session() as session:
        data = calc.balances_by_customer(session)
    total, items = data["total"], data["items"]

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 120px 20px; gap:16px"
    ):
        _page_header("Baaki paise")

        # Kul baaki — the total still owed, highlighted.
        with ui.card().classes("w-full").style(
            f"background:{theme.ORANGE_TINT}; border-radius:{theme.RADIUS_CARD};"
            "box-shadow:none; border:none; padding:20px"
        ):
            with ui.row().classes("w-full items-center justify-between no-wrap"):
                ui.label("Kul baaki").style(
                    f"color:{theme.TEXT_MAIN}; font-size:18px; font-weight:700"
                )
                ui.label(rupee(total)).style(
                    f"color:{theme.ORANGE}; font-size:30px; font-weight:700; line-height:1"
                )

        if not items:
            ui.label("Sab clear! Kisi ka paisa baaki nahi. 🎉").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:16px"
            )
        with ui.column().classes("w-full").style("gap:14px"):
            for entry in items:
                _customer_balance_card(entry)

    bottom_nav("/payments")


# ---------------------------------------------------------------------------
# Hisaab screen (season report): the money picture for a period.
#
# Every number — profit, the cost breakdown, collected vs pending, money
# received by mode — is computed in Python (calc.season_report). This screen
# only draws bars whose widths (`pct`) were already worked out there.
# ---------------------------------------------------------------------------

# Display labels for the breakdown bars. "material" reads as "Kaccha Maal" and
# links to its own detail screen (built in the next step).
_BREAKDOWN_LABELS = {
    "revenue": "Revenue",
    "material": "Kaccha Maal",
    "labor": "Labour",
    "delivery": "Delivery",
    "other": "Other",
}
_MODE_BAR_LABELS = {"cash": "Cash", "upi": "UPI", "bank": "Bank transfer"}


def _period_chip(text: str, active: bool, path: str) -> None:
    bg = theme.STEEL if active else theme.CARD_BG
    fg = "#FFFFFF" if active else theme.TEXT_MAIN
    border = "none" if active else f"1px solid {theme.BORDER}"
    ui.label(text).style(
        f"background:{bg}; color:{fg}; border:{border}; border-radius:999px;"
        "padding:9px 18px; font-size:15px; font-weight:700; cursor:pointer;"
        "white-space:nowrap"
    ).on("click", lambda p=path: ui.navigate.to(p))


def _bar_track(pct: float, color: str) -> None:
    """A rounded track with a single coloured fill sized to `pct` (0–100)."""
    with ui.element("div").style(
        f"width:100%; height:12px; background:{theme.STEEL_TINT};"
        "border-radius:999px; overflow:hidden"
    ):
        ui.element("div").style(
            f"width:{max(pct, 0):.1f}%; height:100%; background:{color};"
            "border-radius:999px"
        )


def _breakdown_row(bar: dict, on_click=None) -> None:
    """One labelled bar in the cost breakdown (revenue / material / …)."""
    label = _BREAKDOWN_LABELS.get(bar["key"], bar["key"].title())
    color = theme.REPORT_COLORS.get(bar["key"], theme.TEXT_SECONDARY)
    clickable = on_click is not None

    col = ui.column().classes("w-full").style(
        "gap:7px;" + ("cursor:pointer" if clickable else "")
    )
    if clickable:
        col.on("click", on_click)
    with col:
        with ui.row().classes("w-full items-center justify-between no-wrap").style("gap:8px"):
            with ui.row().classes("items-center no-wrap").style("gap:6px"):
                ui.label(label).style(
                    f"color:{theme.TEXT_MAIN}; font-size:15px; font-weight:600"
                )
                if clickable:
                    ui.icon("chevron_right").style(
                        f"color:{theme.TEXT_SECONDARY}; font-size:18px"
                    )
            ui.label(rupee(bar["amount"])).style(
                f"color:{theme.TEXT_MAIN}; font-size:15px; font-weight:700"
            )
        _bar_track(bar["pct"], color)


def _report_card():
    """A plain white report section card; returns the card context manager."""
    return ui.card().classes("w-full").style(
        f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
        f"box-shadow:{CARD_SHADOW}; border:none; padding:20px; gap:16px"
    )


def _section_title(text: str) -> None:
    ui.label(text).style(
        f"color:{theme.TEXT_MAIN}; font-size:17px; font-weight:700"
    )


@ui.page("/hisaab")
def hisaab_page(p: str = "season"):
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    if p not in calc.PERIODS:
        p = "season"

    with get_session() as session:
        report = calc.season_report(session, p)
        best_hamper = calc.most_profitable_hamper(session)

    profit = report["profit"]
    profit_positive = profit >= 0

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 120px 20px; gap:18px"
    ):
        _page_header("Hisaab")

        # Period selector: this week / this month / season (last 60 days).
        with ui.row().classes("w-full items-center").style("gap:10px; flex-wrap:wrap"):
            _period_chip("Is hafte", p == "week", "/hisaab?p=week")
            _period_chip("Is mahine", p == "month", "/hisaab?p=month")
            _period_chip("Season", p == "season", "/hisaab?p=season")

        # --- Steel profit card -------------------------------------------
        with ui.card().classes("w-full").style(
            f"background:{theme.STEEL}; border-radius:{theme.RADIUS_CARD};"
            "box-shadow:0 10px 24px rgba(16, 25, 40, 0.18); border:none;"
            "padding:22px; gap:10px"
        ):
            with ui.row().classes("w-full items-center justify-between no-wrap"):
                ui.label("Munafa").style(
                    "color:rgba(255,255,255,0.75); font-size:16px; font-weight:600"
                )
                # Profit margin pill (% of revenue).
                pill_bg = "rgba(255,255,255,0.16)"
                ui.label(f"{report['profit_pct']:.0f}% margin").style(
                    f"background:{pill_bg}; color:#FFFFFF; border-radius:999px;"
                    "padding:5px 12px; font-size:13px; font-weight:700"
                )
            sign = "" if profit_positive else "−"
            ui.label(f"{sign}{rupee(abs(profit))}").style(
                "color:#FFFFFF; font-size:40px; font-weight:700; line-height:1"
            )
            ui.label(
                f"{report['period_label']} · Revenue {rupee(report['revenue'])} "
                f"− Kharch {rupee(report['costs'])}"
            ).style("color:rgba(255,255,255,0.75); font-size:14px; font-weight:500")

        # --- Most profitable hamper (unit price − recipe cost) -----------
        if best_hamper:
            with _report_card():
                with ui.row().classes("w-full items-center justify-between no-wrap"):
                    _section_title("Sabse zyada munafa")
                    ui.label(f"{best_hamper['margin_pct']:.0f}% margin").style(
                        f"background:{theme.TEAL_TINT}; color:{theme.TEAL};"
                        "border-radius:999px; padding:5px 12px; font-size:13px;"
                        "font-weight:700; white-space:nowrap"
                    )
                ui.label(best_hamper["product"]).style(
                    f"color:{theme.TEXT_MAIN}; font-size:18px; font-weight:700"
                )
                ui.label(f"{rupee(best_hamper['profit'])} / hamper").style(
                    f"color:{theme.TEAL}; font-size:28px; font-weight:700; line-height:1"
                )
                ui.label(
                    f"Price {rupee(best_hamper['price'])} − Lagat "
                    f"{rupee(best_hamper['cost'])}"
                ).style(f"color:{theme.TEXT_SECONDARY}; font-size:14px")

        # --- Breakdown bars ----------------------------------------------
        with _report_card():
            _section_title("Breakdown")
            with ui.column().classes("w-full").style("gap:16px"):
                for bar in report["breakdown"]:
                    if bar["key"] == "material":
                        # Kaccha Maal opens its own raw-material detail screen.
                        _breakdown_row(
                            bar,
                            on_click=lambda: ui.navigate.to(f"/kacha-maal?p={p}"),
                        )
                    else:
                        _breakdown_row(bar)

        # --- Collected vs pending ----------------------------------------
        with _report_card():
            _section_title("Paise aaye vs baaki")
            # Two-segment line split by collected / pending.
            with ui.element("div").style(
                f"width:100%; height:14px; background:{theme.STEEL_TINT};"
                "border-radius:999px; overflow:hidden; display:flex"
            ):
                ui.element("div").style(
                    f"width:{report['collected_pct']:.1f}%; height:100%;"
                    f"background:{theme.TEAL}"
                )
                ui.element("div").style(
                    f"width:{report['pending_pct']:.1f}%; height:100%;"
                    f"background:{theme.ORANGE}"
                )
            with ui.row().classes("w-full items-center justify-between no-wrap"):
                _legend_item(theme.TEAL, "Mila", report["collected"])
                _legend_item(theme.ORANGE, "Baaki", report["pending"], align_right=True)

        # --- Money received, by mode -------------------------------------
        with _report_card():
            _section_title("Paise kaise aaye")
            if report["received_total"] <= 0:
                ui.label("Is period mein koi paisa nahi aaya.").style(
                    f"color:{theme.TEXT_SECONDARY}; font-size:15px"
                )
            else:
                # Stacked bar: cash / upi / bank.
                with ui.element("div").style(
                    f"width:100%; height:14px; background:{theme.STEEL_TINT};"
                    "border-radius:999px; overflow:hidden; display:flex"
                ):
                    for mode in report["received_modes"]:
                        color = theme.MODE_COLORS.get(mode["key"], theme.TEXT_SECONDARY)
                        ui.element("div").style(
                            f"width:{mode['pct']:.1f}%; height:100%; background:{color}"
                        )
                with ui.column().classes("w-full").style("gap:8px"):
                    for mode in report["received_modes"]:
                        color = theme.MODE_COLORS.get(mode["key"], theme.TEXT_SECONDARY)
                        with ui.row().classes(
                            "w-full items-center justify-between no-wrap"
                        ):
                            _legend_item(
                                color, _MODE_BAR_LABELS.get(mode["key"], mode["key"]),
                                mode["amount"],
                            )

    bottom_nav("/hisaab")


def _legend_item(color: str, label: str, amount: float, align_right: bool = False) -> None:
    """A coloured dot + label + rupee amount, for the report legends."""
    justify = "flex-end" if align_right else "flex-start"
    with ui.row().classes("items-center no-wrap").style(
        f"gap:8px; justify-content:{justify}"
    ):
        ui.element("div").style(
            f"width:10px; height:10px; border-radius:50%; background:{color}; flex:none"
        )
        ui.label(label).style(f"color:{theme.TEXT_SECONDARY}; font-size:14px")
        ui.label(rupee(amount)).style(
            f"color:{theme.TEXT_MAIN}; font-size:15px; font-weight:700"
        )


# ---------------------------------------------------------------------------
# Kaccha Maal (raw material) screen: opened from the Kaccha Maal line on the
# season report. Two tabs — "Is season" (bought / used / left per ingredient)
# and "Agla season" (a growth-based shopping list). Every number comes from
# calc.kacha_maal_report / calc.shopping_list; this screen only draws them.
# ---------------------------------------------------------------------------

_GROWTH_OPTIONS = [("+10%", 1.1), ("+20%", 1.2), ("+30%", 1.3)]


def _back_header(title: str, back_path: str) -> None:
    """Screen title with a round back button to `back_path`."""
    with ui.row().classes("w-full items-center no-wrap").style("gap:12px"):
        ui.button(icon="arrow_back").props("round flat").style(
            f"color:{theme.TEXT_MAIN}; border:1px solid {theme.BORDER};"
            f"background:{theme.CARD_BG}; width:44px; height:44px"
        ).on("click", lambda: ui.navigate.to(back_path))
        ui.label(title).style(
            f"color:{theme.TEXT_MAIN}; font-size:26px; font-weight:700"
        )


def _ingredient_stat(label: str, value: str, color: str) -> None:
    with ui.column().classes("gap-0").style("flex:1; min-width:0"):
        ui.label(label).style(f"color:{theme.TEXT_SECONDARY}; font-size:12px")
        ui.label(value).style(f"color:{color}; font-size:15px; font-weight:700")


def _ingredient_row(row: dict) -> None:
    """One ingredient: bought / used / left, with a leftover progress bar.

    Over-bought items (more than 15% left) are flagged in orange.
    """
    over = row["over"]
    accent = theme.ORANGE if over else theme.TEAL
    unit = row["unit"]
    with ui.column().classes("w-full").style(
        f"gap:10px; padding:14px 0; border-bottom:1px solid {theme.BORDER}"
    ):
        with ui.row().classes("w-full items-center justify-between no-wrap").style("gap:8px"):
            with ui.row().classes("items-center no-wrap").style("gap:8px; min-width:0"):
                ui.label(row["name"]).style(
                    f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:700"
                )
                if over:
                    _pill("Zyada bacha", theme.ORANGE_TINT, theme.ORANGE)
            ui.label(f"₹{row['latest_cost']:,.0f}/{unit}").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:13px; white-space:nowrap"
            )
        with ui.row().classes("w-full items-center no-wrap").style("gap:10px"):
            _ingredient_stat("Khareeda", f"{calc.fmt_qty(row['bought'])} {unit}", theme.TEXT_MAIN)
            _ingredient_stat("Istemaal", f"{calc.fmt_qty(row['used'])} {unit}", theme.TEXT_MAIN)
            _ingredient_stat("Bacha", f"{calc.fmt_qty(row['left'])} {unit}", accent)
        # Progress bar shows the leftover share; orange when over-bought.
        _bar_track(row["left_pct"], accent)


def _this_season_panel(report: dict) -> None:
    # Total material spend.
    with _report_card():
        ui.label("Kul Kaccha Maal kharch").style(
            f"color:{theme.TEXT_SECONDARY}; font-size:15px; font-weight:500"
        )
        ui.label(rupee(report["total_spend"])).style(
            f"color:{theme.ORANGE}; font-size:32px; font-weight:700; line-height:1"
        )
        ui.label(report["period_label"]).style(
            f"color:{theme.TEXT_SECONDARY}; font-size:14px"
        )

    # Spend by category.
    with _report_card():
        _section_title("Category ke hisaab se")
        if not report["categories"]:
            ui.label("Is period mein koi kharch nahi.").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:15px"
            )
        for cat in report["categories"]:
            color = theme.INGREDIENT_COLORS.get(cat["key"], theme.TEXT_SECONDARY)
            with ui.column().classes("w-full").style("gap:7px"):
                with ui.row().classes("w-full items-center justify-between no-wrap"):
                    ui.label(cat["label"]).style(
                        f"color:{theme.TEXT_MAIN}; font-size:15px; font-weight:600"
                    )
                    ui.label(rupee(cat["amount"])).style(
                        f"color:{theme.TEXT_MAIN}; font-size:15px; font-weight:700"
                    )
                _bar_track(cat["pct"], color)

    # Per-ingredient bought / used / left.
    with _report_card():
        _section_title("Har cheez ka hisaab")
        for row in report["rows"]:
            _ingredient_row(row)


def _shopping_row(item: dict) -> None:
    unit = item["unit"]
    enough = item["needed"] <= 0
    with ui.row().classes("w-full items-center justify-between no-wrap").style(
        f"padding:12px 0; border-bottom:1px solid {theme.BORDER}; gap:12px"
    ):
        with ui.column().classes("gap-0").style("min-width:0"):
            ui.label(item["name"]).style(
                f"color:{theme.TEXT_MAIN}; font-size:16px; font-weight:600"
            )
            if enough:
                ui.label("Kaafi hai").style(
                    f"color:{theme.TEXT_SECONDARY}; font-size:13px"
                )
            else:
                ui.label(
                    f"{calc.fmt_qty(item['needed'])} {unit} × ₹{item['latest_cost']:,.0f}"
                ).style(f"color:{theme.TEXT_SECONDARY}; font-size:13px")
        ui.label(rupee(item["est_cost"])).style(
            f"color:{theme.TEXT_MAIN if not enough else theme.TEXT_SECONDARY};"
            "font-size:16px; font-weight:700; white-space:nowrap"
        )


def _next_season_panel(rows: list) -> None:
    state = {"growth": 1.2}

    @ui.refreshable
    def body() -> None:
        # Growth selector.
        with ui.row().classes("w-full items-center").style("gap:10px; flex-wrap:wrap"):
            ui.label("Kitna zyada?").style(
                f"color:{theme.TEXT_SECONDARY}; font-size:14px; font-weight:600"
            )
            for label, mult in _GROWTH_OPTIONS:
                active = abs(state["growth"] - mult) < 1e-9

                def choose(m=mult):
                    state["growth"] = m
                    body.refresh()

                _growth_chip(label, active, choose)

        plan = calc.shopping_list(rows, state["growth"])
        pct = int(round((state["growth"] - 1) * 100))
        with _report_card():
            _section_title(f"Shopping list · {pct}% zyada")
            for item in plan["items"]:
                _shopping_row(item)
            with ui.row().classes("w-full items-center justify-between no-wrap").style(
                "padding-top:14px"
            ):
                ui.label("Kul").style(
                    f"color:{theme.TEXT_MAIN}; font-size:17px; font-weight:700"
                )
                ui.label(rupee(plan["total"])).style(
                    f"color:{theme.ORANGE}; font-size:22px; font-weight:700"
                )

    body()


def _growth_chip(text: str, active: bool, on_click) -> None:
    bg = theme.TEAL if active else theme.CARD_BG
    fg = "#FFFFFF" if active else theme.TEXT_MAIN
    border = "none" if active else f"1px solid {theme.BORDER}"
    ui.label(text).style(
        f"background:{bg}; color:{fg}; border:{border}; border-radius:999px;"
        "padding:9px 18px; font-size:15px; font-weight:700; cursor:pointer;"
        "white-space:nowrap"
    ).on("click", on_click)


@ui.page("/kacha-maal")
def kacha_maal_page(p: str = "season"):
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )

    if p not in calc.PERIODS:
        p = "season"

    with get_session() as session:
        report = calc.kacha_maal_report(session, p)

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 120px 20px; gap:18px"
    ):
        _back_header("Kaccha Maal", f"/hisaab?p={p}")

        with ui.tabs().props("dense no-caps").classes("w-full").style(
            f"color:{theme.TEXT_SECONDARY}"
        ) as tabs:
            tab_this = ui.tab("Is season")
            tab_next = ui.tab("Agla season")
        with ui.tab_panels(tabs, value=tab_this).classes("w-full").style(
            "background:transparent; box-shadow:none"
        ):
            with ui.tab_panel(tab_this).style("padding:0"):
                with ui.column().classes("w-full").style("gap:18px"):
                    _this_season_panel(report)
            with ui.tab_panel(tab_next).style("padding:0"):
                with ui.column().classes("w-full").style("gap:18px"):
                    _next_season_panel(report["rows"])

    bottom_nav("/hisaab")


# ---------------------------------------------------------------------------
# Settings screen: the app-wide default language. Remembered per browser in
# NiceGUI user storage, so it survives reloads with no account and no keys.
# ---------------------------------------------------------------------------

@ui.page("/settings")
def settings_page():
    theme.apply()
    ui.add_head_html(
        '<meta name="viewport" '
        'content="width=device-width, initial-scale=1, maximum-scale=1">'
    )
    ui.add_head_html(f"<style>{_LISTEN_CSS}</style>")  # reuse .hl-close

    server_mode = stt.server_stt_enabled()
    current = language.default_language()

    with ui.column().classes("w-full max-w-md mx-auto").style(
        "padding:24px 20px 40px 20px; gap:18px"
    ):
        _confirm_header("Settings")

        ui.label("Bhaasha").style(
            f"color:{theme.TEXT_MAIN}; font-size:20px; font-weight:700; margin-top:4px"
        )
        ui.label(
            "Default bhaasha chunein. Har nayi entry isi bhaasha mein suni jayegi "
            "aur summary isi mein padhi jayegi."
        ).style(f"color:{theme.TEXT_SECONDARY}; font-size:15px")

        def _choose(code: str) -> None:
            language.set_default_language(code)
            ui.notify(f"Default bhaasha: {language.label_for(code)}", type="positive")

        with ui.card().classes("w-full").style(
            f"background:{theme.CARD_BG}; border-radius:{theme.RADIUS_CARD};"
            f"box-shadow:{CARD_SHADOW}; border:none; padding:10px 18px"
        ):
            ui.radio(
                {code: label for code, label in language.LANGUAGES},
                value=current,
                on_change=lambda e: _choose(e.value),
            ).props("color=primary").classes("w-full")

        if server_mode:
            ui.label(
                "Sarvam key set hai — bolte waqt bhaasha apne aap pehchaani "
                "jayegi (Auto). Yeh default sirf fallback ke liye hai."
            ).style(
                f"background:{theme.TEAL_TINT}; color:{theme.TEAL}; font-size:14px;"
                f"border-radius:{theme.RADIUS_ROW}; padding:12px 14px; font-weight:600"
            )
        else:
            ui.label(
                "Tip: home par mic ke paas wali chip dabaakar sirf agli entry "
                "ke liye bhaasha badal sakte hain."
            ).style(f"color:{theme.TEXT_SECONDARY}; font-size:14px")


if __name__ in {"__main__", "__mp_main__"}:
    ui.run(
        host="0.0.0.0",
        port=8080,
        title="hisaab-likho",
        reload=False,
        storage_secret=STORAGE_SECRET,
    )
