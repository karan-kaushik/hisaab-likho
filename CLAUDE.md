# CLAUDE.md — hisaab-likho

Project rules and guardrails for this repository. Read this before writing or changing any code.

## What we're building

**hisaab-likho** is a voice-first bookkeeping app for home-run businesses in India
(e.g. festival gift-hamper makers). Users speak — often in mixed Hindi, Marathi,
Gujarati, and English — and the app turns their speech into structured
**orders**, **payments**, and **purchases**.

The core loop: **speak → transcribe → extract fields → compute in Python → store → show the books.**

## Stack (fixed — do not substitute)

- **Language:** Python only. No JavaScript/TypeScript build steps beyond what NiceGUI ships.
- **API / backend:** FastAPI.
- **UI:** NiceGUI.
- **Database:** PostgreSQL, accessed via **SQLModel**.
- **Orchestration:** Docker Compose. Everything (app + Postgres) runs in containers.

## Run contract (non-negotiable)

- `docker compose up` must start the **entire** app with **no extra steps**.
- **No env files required** to run. **No API keys required** to run.
- A fresh clone + `docker compose up` must give a working app out of the box.
- The default experience must never depend on a paid/external key being present.

## Speech-to-text (STT)

- **Default:** the browser's built-in **Web Speech API**. Works with zero keys.
- **Optional upgrade:** **Sarvam** STT, only when a key is configured.

## Extraction (LLM)

- **Model:** Sarvam's **sarvam-105b**, used for field extraction only.
- The language model's **only** job is to extract fields and return **JSON**.
- The model **never** does arithmetic, totals, balances, or business logic.

## Calculation (the hard rule)

- **All** totals, balances, running amounts, and any arithmetic are computed in
  **Python** — never by the LLM, never in SQL business logic that hides intent.
- The LLM gives us structured fields; Python is the single source of truth for numbers.

## Missing-key behavior

- Any feature that needs an API key must degrade gracefully.
- When a required key is absent, show a clear **"Key not set"** message in the UI.
- **Never crash** because a key is missing. The core (Web Speech + Python math) must keep working.

## Security & secrets

- **Never commit secrets.** No keys, tokens, or credentials in source or git history.
- `.env` must stay in `.gitignore` at all times.
- Keys are read from the environment at runtime only; they are optional, never required.

## Git rules (strict)

- **Never change the git configuration.**
- **Never push.**
- **Never create commits unless explicitly asked** — the user handles all commits and pushes.

## Code style

- Keep the code **simple and readable**. Prefer clarity over cleverness.
- Match the surrounding code's naming, structure, and comment density.
- Small, obvious functions. Python is the place for all business logic.

## Workflow

- Work proceeds as numbered prompts. This file (prompt 0) is project context.
- Later prompts build on these rules; this file is the source of truth if anything conflicts.

## Current state

**Built so far:** Docker Compose scaffold (app + Postgres), the themed **Home**
screen — summary cards (Aaj ke orders, Paise aaye, Paise gaye, Baaki), today's
money-movement entries, mic button — and the themed **Listening** screen
(`/listen`), which turns speech into a transcript. Prompt 3 added field
extraction (sarvam-105b via the OpenAI SDK) and the themed **Confirm** screen
(`/confirm`): a transcript becomes a typed entry (order / payment / purchase),
totals are computed in Python, the summary is read aloud, and "Haan, save karo"
saves it (a payment pays down the oldest unpaid order in one transaction);
"Badlo" edits fields, and with no key sample buttons drive the same flow.
Prompt 4 added a shared bottom nav (Home / Orders / Pending / Payments), the **Orders** (`/orders`, All / To Make / Deliver filters), **Pending** (`/pending`, grouped by overdue/today/this-week with a "Deliver ho gaya" button), and **Payments** (`/payments`, kul baaki + per-customer balances) screens, an order `delivery_date` column, a home "Sample se try karein" section, and an `app/samples/` folder of saved transcript+JSON entries (order, purchase, payment, Marathi) that replay through the real confirm screen with no key.
Prompt 5 replaced the per-entry language picker with an app-wide default language — a **Settings** screen (`/settings`, gear icon on Home) remembered in NiceGUI user storage (`HISAAB_STORAGE_SECRET`, built-in default), a home language chip by the mic that overrides the language for the next entry only (or shows "Auto" when a Sarvam key is set, using Sarvam's detected language), a `language` field on every entry and sample JSON, and a localized spoken readback (Devanagari for Hindi/Marathi, Latin for English) that sets `speechSynthesis` to the entry's `hi-IN`/`mr-IN`/`en-IN` voice (falling back to a Hindi voice when no Marathi voice is installed).
Prompt 6 added an `expenses` table (amount, category labor/delivery/other, mode, note, date) with seeded labour/delivery costs, a fourth `expense` extraction intent saved through the same confirm screen with a localized readback, and a fifth **Hisaab** tab (`/hisaab`, this-week/this-month/season=last-60-days periods) showing a Python-computed steel profit card (revenue − material − labour − delivery − other, plus margin %), breakdown bars (material labelled "Kaccha Maal", opens a detail screen in a later step), a collected-vs-pending line, and a money-received-by-mode bar.
Prompt 7 added `ingredients` (name, unit, category dry_fruits/chocolates/baked/packaging/other, latest_unit_cost) and `recipe` (product → ingredient, per-hamper quantity in the ingredient's unit) tables, linked `purchases` to an ingredient (new `ingredient_id`/`unit` columns, `quantity` now float): `save_purchase` matches the spoken item to an ingredient by name, converts the bought quantity into the ingredient's unit in Python (`calc.convert_quantity`, e.g. 500 g → 0.5 kg) and refreshes its latest unit cost, creating an "other" ingredient when nothing matches. Seeds 8 ingredients across the 4 categories, recipes for both hampers, and per-ingredient purchases tuned to the seeded orders. The Kaccha Maal line on the season report now opens the **Kaccha Maal** screen (`/kacha-maal?p=<period>`, back button to the report, two tabs): "Is season" shows total material spend, a by-category bar, and per-ingredient bought/used (order qty × recipe qty)/left with a leftover progress bar (orange when >15% left); "Agla season" has +10/+20/+30% growth buttons and a shopping list (needed = used × growth − left, estimated cost at latest price, with a total). The season report also gained a "Sabse zyada munafa" card for the most profitable hamper (unit price − per-hamper recipe cost). New calc: `kacha_maal_report`, `shopping_list`, `most_profitable_hamper`, `convert_quantity`, `fmt_qty`; theme gained `INGREDIENT_COLORS`.
Prompt 8 was a "clone-and-run judge" audit (no code changes needed): verified `docker compose up` works with no env file and no keys — compose has no `env_file` and every variable defaults (`SARVAM_API_KEY:-`, `HISAAB_STORAGE_SECRET:-hisaab-likho-dev-secret`, inline `DATABASE_URL`), port 8080 is mapped, the db healthcheck gates the app via `depends_on: service_healthy`, `init_db()` creates all tables (incl. `ingredients`/`recipe`/`expenses`) and `seed_if_empty` only seeds an empty db (restart-safe), the storage secret has a built-in default, every key-gated path degrades to a clear message instead of crashing (`/api/transcribe` → "Key not set", `/confirm` live → "Extraction key not set", home/listen → Web Speech + "Auto"/sample fallback), all five samples and the Hisaab season report + Kaccha Maal screens run from seed data alone, and `.env` is gitignored with no real key in source, `CLAUDE.md`, or git history.
Prompt 9 put the whole app on India time (IST): new `app/clock.py` (fixed +05:30, no DST) is the single clock — `today`, the overdue/today/this-week grouping, the report windows, and every displayed time are Asia/Kolkata (timestamps are still *stored* as UTC instants; derivation and display convert to IST), seed day-offsets and resolved delivery dates are IST-anchored, and `docker-compose` sets `TZ=Asia/Kolkata` with `tzdata` added to the image so the container OS and Postgres session agree.
Prompt 10 fixed the `/confirm` page timing out on build when a Sarvam key is set: the page now renders instantly with a spinner + "Samajh rahe hain…", and only after `await ui.context.client.connected()` does the `sarvam-105b` extraction run in the background via `run.io_bound` wrapped in `asyncio.wait_for` (30s cap, matching the OpenAI client's own 30s timeout) — on success it swaps the spinner for the confirm card and plays the readback, and on failure/timeout it shows a clear error with "Phir se try karein" and "Transcript badlein" (edit-and-retry). The same hardening was applied to `POST /api/transcribe`/`stt.transcribe` (30s Sarvam + ffmpeg timeouts, 30s `wait_for` ceiling, clean 504/502 errors).
Prompt 11 let orders capture a whole-order **total**, not just unit price: `NewOrder` gained an optional `total` field, the extraction prompt now tells the model to fill exactly one of `unit_price`/`total` (whichever was said — "1500 per hamper" → unit_price, "9000 total"/"kul 9 hazaar"/"sab milake 9000"/"6 hamper 9000 mein" → total) and never compute either. New `calc.order_amounts` reconciles in Python: total+qty → unit price, unit price → total, both-and-mismatched → a "Total kaunsa sahi hai?" conflict card (orange, user taps the right total), neither → a highlighted "price ya total batao" prompt (and the edit form flags the price fields); balance is always total − advance, and save is blocked until the amount is unambiguous. The confirm screen moved all order money into the totals card and `readback`/`_save` use the resolved figures.
Prompt 12 made Confirm-screen corrections voice-first: a **"Bolkar badlo"** mic captures one spoken reply (browser Web Speech by default via `window.hlAskAndListen`, or Sarvam STT when a key is set), Python keyword-classifies it — "haan/sahi hai/ho/yes" saves (same as "Haan, save karo"), a bare "nahi" asks "Kya badalna hai?", and any detail goes to a new `extract.extract_correction` (sarvam-105b) that returns ONLY the changed fields, which `_apply_correction` merges and recomputes in Python before reading the updated card back in the entry's language. Missing required fields (customer / quantity / price / payment-mode-when-advance) are asked one at a time (e.g. "Per hamper kitne ka?") with auto-listen after the question; if the browser blocks auto-start it shows a pulsing "Jawab boliye" mic. The old text fields stay as a smaller "Type karke badlein" fallback.
Prompt 13 fixed sarvam-105b timing out (reasoning is on by default): both the extraction and correction calls now go through one `_sarvam_chat` helper that disables reasoning (`extra_body={"reasoning_effort": None}` → `"reasoning_effort": null`, since the SDK drops top-level None), constrains the reply with a `response_format` json_schema built from the four Pydantic models, caps `max_tokens` at 500, shortens the system prompt, and logs the real outgoing request body once (httpx event hook, `[sarvam] request body:`) to confirm the null reasoning; the model is now `SARVAM_LLM_MODEL` (default `sarvam-105b`, e.g. `sarvam-30b`), wired through `docker-compose`, `.env.example`, and the README.

**Main files**
- `docker-compose.yml` — `app` + `db` (postgres:16-alpine). Credentials inline,
  named volume, healthcheck; app waits for a healthy db. `DATABASE_URL` and
  optional `SARVAM_API_KEY` set here. No env file needed.
- `Dockerfile` — python:3.12-slim + ffmpeg; runs `python -m app.main`.
- `requirements.txt` — nicegui, sqlmodel, psycopg (v3), requests, openai (extraction, key only). DB URL uses `postgresql+psycopg://`.
- `app/theme.py` — **the one design system** (see below).
- `app/models.py` — SQLModel tables.
- `app/db.py` — engine + `init_db()`: waits for db, creates tables, seeds if empty.
- `app/seed.py` — sample data, loaded only when the db is empty.
- `app/calculations.py` — **all numbers** (totals, balances, feeds, order totals) computed in Python.
- `app/extract.py` — Pydantic intent models + one extraction function (sarvam-105b
  via OpenAI SDK, JSON-only, retry once); delivery phrases resolved to dates in Python.
- `app/save.py` — persists a confirmed entry; fuzzy customer/product match; a
  received payment pays down the oldest unpaid order in a single transaction.
- `app/stt.py` — **optional** server STT: ffmpeg → 16 kHz mono WAV → Sarvam
  `/speech-to-text` (saaras:v4, codemix, auto language detect). Only runs when
  `SARVAM_API_KEY` is set; no Python audio libraries.
- `app/main.py` — NiceGUI pages/UI; home + `/listen` + `/confirm`; `POST /api/transcribe`
  (server STT path); starts the server.

**Theme:** `app/theme.py` holds every colour, radius, the Mukta font, and
`theme.apply()`. **Every screen must import it and call `theme.apply()`** — do
not hard-code colours, fonts, or radii in pages.

**Database & data:** Postgres via SQLModel. Tables: `customer`, `products`,
`order` (quantity, unit_price, customizations JSON, status), `payment`
(direction in/out, amount, mode, order link), `purchases`, `entry_log` (raw
transcript, extracted JSON, model). On startup `init_db()` creates tables and,
only if empty, loads seed data (5 customers, 2 hampers, a few orders/payments/
purchases/entries). Datetimes are timezone-aware UTC.

**Run:** `docker compose up` (add `--build` after changing deps or code). App at
`http://localhost:8080`. `docker compose down -v` resets the database + reseeds.
