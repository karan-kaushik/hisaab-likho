# CLAUDE.md — Hisaab Likho (TypeScript spike)

Project rules and guardrails for this branch. Read this before writing or
changing any code.

> These rules are for the **TypeScript rewrite** on `main`. The old Python /
> FastAPI / NiceGUI / PostgreSQL / Docker rules do **not** apply here — they
> live only on the `hackathon` branch and the `hackathon-submission` tag.

## What we're building

**Hisaab Likho** is a voice-first bookkeeping app for home-run businesses in
India (e.g. festival gift-hamper makers). You type or speak an order and it is
saved. This branch is an early **spike**: get the stack and the core loop right,
keep it small.

The loop today: **type or speak → basic parse → store locally → show the list.**

## Stack (fixed — do not substitute)

- **Language:** TypeScript only. No other language, no UI framework.
- **Build tool / dev server:** Vite.
- **Storage:** Dexie (IndexedDB) in the browser.
- **Tests:** Vitest.
- **App shape:** a PWA — web app manifest + service worker, installable and
  works offline.

## Rules

- Every save, edit and delete goes through `commitChange` in `src/ledger.ts`, which writes its `activity` row in the same transaction; no other code writes to the activity table.

### Money maths
- **All** money maths lives in plain, pure functions in `src/money.ts` — no
  framework, no AI, no network. Pure functions so they are trivial to test.
- Keep arithmetic out of the UI and out of storage code.
- Raw materials are bought in kilograms or pieces and counted in grams (kilograms packed in grams) or pieces (packed as pieces, converted with the ingredient's pieces-per-kg factor, asked before the purchase is saved).

### UI language
- All user-facing text is **English only**: titles, labels, placeholders,
  buttons, list headings, messages, notes. Stored data and the saved list also
  display in English.
- Keep **code comments in English** too.
- One deliberate exception: the note telling the user they can speak in Hindi may
  name "Hindi". The app itself never chooses a language — the text box carries
  `lang="hi-IN"` and the phone keyboard handles voice input.

### AI keys (the hard rule)
- There is no AI call yet. When one is added, the **AI key must never reach the
  browser.** Any model call goes through a server/proxy; the key stays on the
  server, read from the environment at runtime.
- **Never commit secrets.** `.env` stays in `.gitignore`. No keys, tokens, or
  credentials in source or git history.

### Code style
- Keep the code **simple and readable**. Prefer clarity over cleverness.
- Small, obvious functions. Match the surrounding code's naming and structure.

## Layout

- `index.html` — the single page shell.
- `src/main.ts` — boots the app: registers the service worker and runs the
  hash router that swaps screens under the bottom nav.
- `src/nav.ts` — the bottom navigation bar and the shared routing contract.
- `src/money.ts` — pure money functions (`balance`, `orderAmounts`,
  `orderValue`, `oldestUnpaidOrderId`, `profitSummary`).
- `src/money.test.ts` — Vitest tests for the money functions.
- `src/parse.ts` — the basic text parse (customer / quantity / amount).
- `src/intent.ts` + `src/intentRules.ts` — the Home entry router (order / payment / purchase / expense, English and Hindi keywords in one rules module).
- `src/db.ts` — Dexie database (schema `SCHEMA_VERSION`, v1→v2 upgrade) and the
  save / load / payment / mark-delivered helpers.
- `src/queries.ts` — derived screen data (summaries, order list, pending groups,
  balances) built on top of `db.ts` and `money.ts`.
- `src/dates.ts` — IST date helpers (today, overdue / this-week grouping).
- `src/format.ts`, `src/dom.ts`, `src/components.ts` — display + DOM helpers.
- `src/prefs.ts` — the stored input-language preference.
- `src/demo.ts` — dev-only sample data (off by default; see below).
- `src/screens/*.ts` — one module per screen (see Screens).
- `src/style.css` — theme colours and layout.
- `public/manifest.webmanifest`, `public/sw.js`, `public/icon-*.png` — the PWA.

## Screens

- **Home** (`src/screens/home.ts`) — four summary cards (orders today, money in,
  money out, pending), a recent-entries list, and the text box with the
  keyboard-mic note; Save still uses the basic parse.
- **Orders** (`src/screens/orders.ts`) — every order with All / To make /
  Delivered filter chips; each card shows customer, product, quantity, delivery
  date, total and balance due.
- **Pending** (`src/screens/pending.ts`) — undelivered orders grouped Overdue /
  Today / This week / Later, sorted by delivery date, each with Mark delivered.
- **Payments** (`src/screens/payments.ts`) — total still owed plus one card per
  customer with their balance, each with Mark received (editable amount, Cash / UPI / Bank transfer, applied oldest-order-first in one transaction) and Remind on WhatsApp (share sheet or copy; no phone numbers stored, no WhatsApp API).
- **Settings** (`src/screens/settings.ts`) — default input language (English or
  Hindi) saved in localStorage; it only sets the Home text box's `lang`.
- **Hisaab** (`src/screens/hisaab.ts`) — hub on the Hisaab tab with two cards, Reports and Raw materials, each opening its section with a back button.
- **Reports** (`src/screens/reports.ts`) — profit in a teal card for This week / This month / This season (last 60 days), money as bars, collected vs pending, and the most profitable hamper.
- **Raw materials** (`src/screens/materials.ts`) — This season: material spend, bought / used / left per ingredient (orange when over 15% is left), and a purchase form that sets latest costs; Next season: growth buttons and a shopping list. Links to Recipes.
- **Recipes** (`src/screens/recipes.ts`) — add hamper types (name and selling price) and each hamper's ingredients (name, quantity per hamper, grams / kilograms / pieces), saved to Dexie.

## Dev-only demo data

`src/demo.ts` can seed sample rows for manual testing. It is **off by default**
and never runs in a production build — it needs a dev build **and**
`localStorage.setItem("hisaab.demo", "on")`, then a reload.

## Run

```bash
npm install
npm run dev     # dev server
npm test        # Vitest
npm run build   # production build
```
