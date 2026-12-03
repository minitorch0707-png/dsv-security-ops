# DSV Security Operations: shift reporting (internal pilot)

Phone-first guard shift checklist and a desktop repository/reporting app for **DSV Road, Brampton, ON** (24/7 security coverage).

- **Guard intake.** Production intake is Microsoft Forms → Power Automate → SharePoint, reached by a QR code. Urgent alerts run in Microsoft 365 even when no desktop is open. For development, a **synthetic demo form** is built from the same schema.
- **Desktop app.** "DSV Security Operations" (Electron + TypeScript + React + SQLite) covers weekly briefings, exceptions and follow-up, the shift archive (calendar/list/search), source records, exports, and sync/worker health.
- **Headless worker.** The same code runs as `--worker`. It handles scheduled sync, coverage, the alert outbox, weekly publication with leases and idempotency, and a heartbeat. The production target is Windows Task Scheduler on a managed always-on host.
- **Deterministic reporting engine.** It produces a one-page weekly briefing plus an on-demand daily view. Optional **local** narration uses Ollama on loopback (`qwen3:4b`), and the app falls back to the template on any failure.

> **Status:** private development build. Everything runs locally on synthetic data. Nothing is deployed to a DSV tenant, and nothing is signed. See **[docs/RELEASE_STATUS.md](docs/RELEASE_STATUS.md)** for exactly what is verified, and **[docs/GO_LIVE_CHECKLIST.md](docs/GO_LIVE_CHECKLIST.md)** for the DSV decisions still needed.

## Quick start (Mac or Linux, Node 22+)
```bash
npm ci
npm test                 # unit + contract tests
npm start                # builds and opens the desktop in the DEMO environment
```
In the app: **Setup → Load synthetic data**, then open **Overview**, **Reports**, **Archive** and **Exceptions**. The demo guard form is at `http://127.0.0.1:4780/f` (see Setup for the QR). More detail is in [docs/SETUP.md](docs/SETUP.md).

## Repository map
| Path | Contents |
|---|---|
| `src/core` | Form schema (single source of truth), roster/DST, normaliser, exception rules, coverage, report facts, rendering, local AI adapter |
| `src/store` | SQLite schema/migrations, idempotent ingest, snapshots, publication, exports |
| `src/adapters` | Notification outbox, CSV/JSON/SharePoint import, Microsoft Graph, demo guard intake server |
| `src/worker` | Headless worker jobs, CLI, schedulers, demo seed |
| `src/main`, `src/renderer` | Electron main/preload (role-gated API) and React UI |
| `fixtures/` | Synthetic guards and example weeks (no real names, scans or times) |
| `m365/` | Microsoft 365 kit: Forms authoring guide, mapping manifest, SharePoint PnP script, Power Automate action maps, app registration (`npm run kit`) |
| `samples/` | Synthetic QR sign (PNG/PDF) and one-page example briefing (`npm run samples`) |
| `docs/` | Setup, architecture, worker, Windows install, Ollama, operator runbook, security, go-live, release status |
| `.github/workflows` | CI (tests, typecheck, build, E2E) and release packaging on native runners |

## Commands
| Command | Purpose |
|---|---|
| `npm test` / `npm run typecheck` | Tests / type check |
| `npm run build` | Bundle worker/main/preload (esbuild) and renderer (Vite) |
| `npm start` | Build and launch the desktop (demo) |
| `npm run worker -- --env demo cycle` | One headless worker cycle |
| `npm run demo:reset` | Wipe and reseed the demo environment only |
| `npm run kit` | Regenerate the Microsoft 365 kit from the schema and rules |
| `npm run samples` | Regenerate synthetic samples |
| `npm run signage -- --url <forms link> --label "<post>"` | Production QR PNG + Letter sign |
| `npm run e2e` | Electron + phone-viewport end-to-end test (needs a display or `xvfb-run`) |
| `npm run dist:mac` / `npm run dist:win` | Package (run on the native OS; see docs/RELEASE_STATUS.md) |

## Data handling
Real scans, signatures, guard names, precise event times, handwritten notes, tenant secrets, certificates, models, SQLite files and generated operational reports **never go in Git, CI logs or artifacts** (enforced by `.gitignore` and the CI data guard). Demo and DSV data live in separate per-environment folders. See [docs/SECURITY.md](docs/SECURITY.md).
