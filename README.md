# Hisaab Likho

**A spike.** This branch is an early, exploratory rewrite of Hisaab Likho as a
TypeScript web app. It is not production code — it exists to try out the stack
and the core idea: a voice-first way to keep simple books, where you type or
speak an order and it is saved locally on the device.

Right now the app does one thing: you type or speak some text, a basic parse
pulls out a customer name, a quantity, and an amount, and the order is saved to
the browser's IndexedDB so it survives a reload. There is no AI and no network
call yet.

## Stack

- **TypeScript** + **Vite** (no UI framework)
- **Dexie** for IndexedDB storage
- **Vitest** for tests
- A **PWA** (web app manifest + service worker) so it installs and opens offline

## Run it

Requires Node.js.

```bash
npm install
npm run dev
```

Then open the URL that Vite prints (usually http://localhost:5173).

## Test

```bash
npm test
```

This runs the Vitest suite, including the test for the pure `balance` money
function (`total - advance`).

## Build

```bash
npm run build
```

## Notes

- All money maths lives in plain, pure functions (`src/money.ts`) — easy to test,
  no framework involved.
- The text box has `lang="hi-IN"` so phone keyboards offer Hindi voice typing.
  The app itself does not choose the language; the keyboard handles that.
- No API keys live in the code, and `.env` is git-ignored.

## Hackathon version

The original hackathon submission — a Python / FastAPI / NiceGUI / PostgreSQL app
run with Docker Compose — is preserved at the **`hackathon-submission`** tag (and
on the `hackathon` branch). Check it out to run that version:

```bash
git checkout hackathon-submission
```
