# DSV Security Operations (standalone)

Guards scan a QR code, fill in a phone-friendly checklist (the 11 checks, shift, issue and follow-up fields) and submit. The response reaches the desktop app automatically, and **daily** and **week-to-date** briefings appear and update on their own. A **final weekly briefing + PDF** is saved at the configured cutoff (caught up after downtime). Wording is by local Ollama when available, otherwise a template; facts, counts and links are always computed by code.

- The form and its **private authenticated response feed** are a tiny Cloudflare Worker + D1 database you deploy yourself ([relay/README.md](relay/README.md)) — no DSV IT, no Microsoft tenant.
- The desktop app (Windows x64 installer, Mac arm64) pulls the feed, keeps the archive on the computer, shows where each record came from, the last successful sync, the next scheduled run, and clear reasons for any empty or failed state.
- Optional background job (Windows Task Scheduler / macOS LaunchAgent) keeps collecting and briefing with the app window closed.
- *Ask about reports* chat (read-only, grounded in saved records, clickable source IDs) and *Export archive* (complete JSON incl. original submissions and corrections).
- Microsoft Forms Excel import remains as an advanced fallback only ([docs/FORM_SETUP.md](docs/FORM_SETUP.md)).

Docs: **[HANDOFF (one page)](docs/HANDOFF.md)** · [QUICK_GUIDE](docs/QUICK_GUIDE.md) · [relay deploy](relay/README.md) · [Ollama](docs/OLLAMA.md) · [Security](docs/SECURITY.md) · **[STATUS — what is and is not proven](docs/STATUS.md)**

## Develop
```bash
npm ci
npm test                # unit + relay + relay→app integration tests
npm start               # builds and opens the app (live archive, starts empty)
npm run relay:node      # run the form + feed locally (FEED_TOKEN=... PORT=4791)
npm run e2e             # Electron E2E: phone viewport → local relay → live briefings → chat
npm run dist:win        # Windows installer (build on Windows or via the windows-verify workflow)
npm run dist:mac        # on a Mac
```
Headless/admin switches on the app executable: `--background --once` (one sync+briefing cycle, no window), `--configure-relay=<url>`, `--confirm-shift-times`, `--install-background`, `--remove-background`, `--background-status`.

Real reports, credentials and databases are never committed (`scripts/data-guard.mjs` enforces this in CI). The feed key lives only in the OS secure store / Worker secret.
