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

### Money maths
- **All** money maths lives in plain, pure functions in `src/money.ts` — no
  framework, no AI, no network. Pure functions so they are trivial to test.
- Keep arithmetic out of the UI and out of storage code.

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
- `src/main.ts` — builds the page, wires Save, renders the saved list, registers
  the service worker.
- `src/money.ts` — pure money functions (e.g. `balance`).
- `src/money.test.ts` — Vitest tests for the money functions.
- `src/parse.ts` — the basic text parse (customer / quantity / amount).
- `src/db.ts` — Dexie database and the save / load helpers.
- `src/style.css` — theme colours and layout.
- `public/manifest.webmanifest`, `public/sw.js`, `public/icon-*.png` — the PWA.

## Run

```bash
npm install
npm run dev     # dev server
npm test        # Vitest
npm run build   # production build
```
