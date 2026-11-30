# hisaab-likho — हिसाब लिखो

**Voice-first bookkeeping for home-run businesses in India.** You speak — in
mixed Hindi, Marathi, or English — and the app turns your words into structured
**orders**, **payments**, **purchases**, and **expenses**, then shows you the
books: what's due, who owes money, and how much profit you made this season.

The core loop is: **speak → transcribe → extract fields → compute in Python →
store → show the books.** The language model only ever extracts fields; **every
rupee, total, and balance is calculated in Python.**

## Who it's for

Small home-run makers — think a family running a festival gift-hamper business
from the kitchen. They take orders over the phone and WhatsApp, juggle advances
and balances in their head, and have no time for a spreadsheet. hisaab-likho
lets them keep the books by just talking, the way they already talk to customers.

## Run it

No env file, no API keys, no setup. From the repo root:

```bash
docker compose up
```

Then open **http://localhost:8080**.

That's it — Docker Compose starts the app and a PostgreSQL database together, and
on first run the database is seeded with sample customers, hampers, orders,
payments, purchases, expenses, ingredients, and recipes, so every screen has real
data to show.

> Reset the data any time with `docker compose down -v` (drops the database and
> re-seeds on the next `up`).

## Works with no keys

A fresh clone + `docker compose up` gives a fully working app:

- ✅ Voice entry using the **browser's built-in speech recognition**
- ✅ **5 sample entries** that run the complete confirm → save flow (see below)
- ✅ All screens: Home, Orders, Pending, Payments, Hisaab, Kaccha Maal, Settings
- ✅ All totals, balances, the season profit report, and the raw-material report
- ✅ Spoken read-back of each entry in Hindi / Marathi / English

A Sarvam API key is a **pure upgrade**, never a requirement. When it's absent the
app shows a clear message where that feature would be and keeps working — it never
crashes because a key is missing.

## Environment variables

Everything has a default. The app runs with none of these set.

| Variable | Default | What it unlocks | Where to get it |
|---|---|---|---|
| `SARVAM_API_KEY` | _(empty)_ | Optional upgrade: **server speech-to-text with automatic language detection** (Sarvam `saaras:v4`) and **field extraction** from free-spoken transcripts (Sarvam `sarvam-105b`). Without it, voice uses the browser recognizer and the 5 samples drive the flow. | [sarvam.ai](https://www.sarvam.ai) dashboard |
| `SARVAM_LLM_MODEL` | `sarvam-105b` | The Sarvam model used for field extraction. Set to `sarvam-30b` if extraction is slow. | n/a |
| `HISAAB_STORAGE_SECRET` | `hisaab-likho-dev-secret` | Signs the per-browser cookie that remembers your chosen default language. Built-in default, so no env file is needed. | n/a |
| `DATABASE_URL` | set by Compose to the bundled Postgres | PostgreSQL connection string. Compose wires this to the `db` service automatically. | n/a |
| `TZ` | `Asia/Kolkata` | Container OS + Postgres session clock. The app's date/time logic is India time regardless (see below). | n/a |

The database container also reads the standard `POSTGRES_USER` / `POSTGRES_PASSWORD`
/ `POSTGRES_DB` (all set inline in `docker-compose.yml`).

## How the voice pipeline works

1. **Listen (default, no key).** The browser's built-in **Web Speech API** turns
   your speech into a transcript, live, on the device. Zero keys.
2. **Listen (upgrade, with a Sarvam key).** When `SARVAM_API_KEY` is set, the app
   records the audio and sends it to **Sarvam speech-to-text (`saaras:v4`)**, which
   handles code-mixed Hindi/Marathi/English and **auto-detects the language**.
3. **Extract fields.** The transcript goes to **Sarvam `sarvam-105b`** (105-billion
   parameter model), whose **only** job is to read the messy sentence and return
   **JSON** fields — customer, product, quantity, amount, mode, and so on. It never
   does arithmetic.
4. **Compute in Python.** Totals, advances, balances, "baaki", profit, material
   bought/used/left — **all calculated in Python**, the single source of truth for
   every number.
5. **Confirm & save.** You see the typed entry and a Python-computed total, hear a
   spoken summary in the entry's language, and tap **"Haan, save karo"** (or
   **"Badlo"** to edit a field first).

### Try the full flow with no key — the 5 samples

The Home and Confirm screens have a **"Sample se try karein"** section with five
saved entries. Each one carries a real transcript plus the exact JSON an extraction
would produce, and **replays through the identical confirm → save code path** — so
you can walk the whole speak-to-books loop **without any API key**:

| Sample | What it demonstrates |
|---|---|
| **Sample order** | A new hamper order with an advance (Hindi) |
| **Sample kharidari** | A raw-material purchase (Hindi) |
| **Sample payment** | Money received from a customer (Hindi) |
| **Sample kharcha** | A labour expense (Hindi) |
| **Marathi order** | A new order spoken in **Marathi**, read back in Marathi |

Tap one, review the fields, hear the read-back, and save — it writes to the real
database and updates every screen.

## Supported browsers

| Browser | Voice input |
|---|---|
| **Chrome / Edge** | ✅ Full built-in speech recognition |
| **Safari** | ✅ Built-in speech recognition |
| **Firefox** | ⚠️ No Web Speech API — the Listening screen shows a clear message, and **the 5 samples still work**, so you can run the full flow |

Microphone access requires `localhost` or HTTPS (a standard browser rule).

## Languages

Hindi (`hi-IN`), Marathi (`mr-IN`), and English (`en-IN`). The default is chosen on
the **Settings** screen and remembered per browser; the Home screen's chip can
switch the language for the **next entry only**. The spoken read-back follows the
entry's language — Devanagari for Hindi/Marathi, Latin for English. With a Sarvam
key, the language is auto-detected instead ("Auto").

## Dates and times — India time

Everything is **Asia/Kolkata (IST)**: "today", the overdue / today / this-week
grouping, the report windows (this week / this month / season = last 60 days), and
every time shown on screen. Timestamps are stored as UTC instants internally and
converted to IST for all grouping and display.

## The screens

| Screen | Path | What it does |
|---|---|---|
| **Home** | `/` | Today's summary cards — **Aaj ke orders**, **Paise aaye**, **Paise gaye**, **Baaki** — today's money-movement entries, the sample buttons, and the mic button. Gear icon opens Settings. |
| **Listening** | `/listen` | Records your speech into a live transcript (browser recognizer, or Sarvam with a key), then continues to Confirm. |
| **Confirm** | `/confirm` | Shows the extracted entry (order / payment / purchase / expense) with Python-computed totals, reads it aloud, and saves on **"Haan, save karo"** (or **"Badlo"** to edit). A received payment pays down the customer's oldest unpaid order. With no key, the sample entries drive this screen. |
| **Orders** | `/orders` | Every order as a card, with **Sab / Banana hai / Deliver** filters and live counts. Each card shows product × quantity, delivery date, total, and balance. |
| **Pending** | `/pending` | To-make orders grouped by urgency — **Overdue / Aaj / Is hafte / Baad mein** — each with a **"Deliver ho gaya"** button that marks it delivered. |
| **Payments** | `/payments` | **Kul baaki** (total still owed) plus one card per customer who owes, biggest first. |
| **Hisaab** | `/hisaab` | The season report for **Is hafte / Is mahine / Season (60 din)**: a profit card (revenue − material − labour − delivery − other, with margin %), the most-profitable hamper (unit price − recipe cost), a cost breakdown, collected-vs-pending, and money received by mode. All numbers computed in Python. |
| **Kaccha Maal** | `/kacha-maal` | Opened from the **Kaccha Maal** line on the report. **"Is season"**: total material spend, spend by category, and per-ingredient **bought / used / left** — where *used* = order quantity × the recipe quantity per hamper — with a leftover bar that flags anything over-bought. **"Agla season"**: a **+10% / +20% / +30%** growth shopping list (needed = used × growth − left) with estimated cost at the latest price. |
| **Settings** | `/settings` | Choose the default language, remembered per browser. |

## Built with

Python only — **FastAPI** + **NiceGUI** for the app, **PostgreSQL** via **SQLModel**
for storage, all orchestrated with **Docker Compose**. The language model (Sarvam)
extracts fields; Python owns every calculation.

---

*hisaab-likho was built by dictating its requirements and prompts to **Claude Code**
using **Wispr Flow** — a voice-first app, written largely by voice.*
