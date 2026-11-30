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
