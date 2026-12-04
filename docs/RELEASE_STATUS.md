# Release and tenant verification status

**Version 0.1.0, private development build, UNSIGNED.** Last updated 2026-12-03. Each claim names its evidence. "Not verified" means exactly that.

## Verified locally (Linux container, Node 22.23, Electron 45.6.1 / Node 24, SQLite 3.54 via `node:sqlite`)
| Area | Evidence |
|---|---|
| Unit, contract and integration tests | `npm test`: 50 tests across roster/DST, normaliser, ingest idempotency, collisions, corrections, rules, coverage, report facts, AI validation/fallback/prompt injection, publication/revisions/leases, CSV injection, the M365 kit contract (the flow urgent expression equals the engine on 3,000 random responses), and DB reopen/migration persistence |
| Type check | `npm run typecheck`: clean |
| Desktop + phone demo, end to end | `xvfb-run -a node test/e2e/desktop.e2e.mjs`: phone-viewport demo form → ingest → urgent alert delivered to the demo channel → visible in the desktop; the same guard files two different shifts and both are accepted; a retried submission is idempotent |
| One-page weekly briefing | `npm run samples`: `samples/weekly-briefing-EXAMPLE-2026-11-23.pdf` is 1 Letter page; 19 expected / 17 on time / 1 late / 1 missing; incomplete inspection; recurring issue grouped as 1 case |
| QR signage | `samples/guard-qr-DEMO.png` and `guard-qr-DEMO-sign.pdf` (1 page, labelled SYNTHETIC DEMO) |
| Packaged app (Linux unpacked, electron-builder 26.18) | `npm run dist:dir`, then the packaged binary ran `--worker --env demo seed-demo`, `cycle` (published) and `--env dsv cycle` (no demo data, separate folder, file mode 600) |
| Headless worker idempotency | A repeated `cycle` gives `unchanged`; no duplicate publications or notifications |

## Prepared but NOT verified
| Item | State | Needed |
|---|---|---|
| **macOS arm64 DMG/ZIP** | `release.yml` job on `macos-14` with a headless smoke test, checksums and a `codesign` report | Run the workflow in the approved private repo; install and launch on the user's Mac. Unsigned and not notarized unless Developer ID secrets are authorized |
| **Windows x64 NSIS installer** | `release.yml` job on `windows-latest` with an unpacked headless smoke test, SHA-256 and an Authenticode report | **Never run on real Windows or an approved VM.** Install, launch, upgrade with data kept, uninstall, and the Task Scheduler path ([WINDOWS_INSTALL.md](WINDOWS_INSTALL.md), [WORKER.md](WORKER.md)) are untested. Unsigned unless DSV signing is authorized |
| CI | `.github/workflows/ci.yml` (data guard, typecheck, tests, kit freshness, build, E2E) | **No Git remote is configured.** Nothing was pushed. Run it once the private repo is designated |
| Microsoft Forms build | Exact authoring kit in `m365/forms/` | Build in the tenant; record question IDs in the mapping manifest; run the acceptance checks |
| Power Automate intake + alert flow, heartbeat watchdog | Action maps plus a generated urgent expression in `m365/power-automate/` | Build in a solution; test idempotency, the Teams post, the failure path, and reconciliation |
| SharePoint lists/library | `m365/sharepoint/Provision-DsvSecurityLists.ps1` (PnP, `-WhatIf` supported) | **The script has not been executed** (no tenant, no PowerShell here) |
| Microsoft Graph adapter | `src/adapters/graph/graph.ts`: certificate worker auth, PKCE desktop, listItem delta, briefing upload, heartbeat, ETag lease | **Never called against a live tenant.** Open item: the worker currently loads a PEM key path. A Windows certificate-store signer (non-exportable key) is preferred for production |
| Local AI with a real Ollama | Adapter, validation and fallback are tested with a simulated Ollama | Not run against a real `qwen3:4b`. Quality, latency, memory and license review are needed on the user's Mac and a DSV Windows machine |
| Production QR | Generator ready (`npm run signage`) | Needs the final form link; print at full size and scan on a real phone |

## Not done / out of scope until DSV input
All items in [GO_LIVE_CHECKLIST.md](GO_LIVE_CHECKLIST.md): real roster times (the DSV environment refuses to publish while times are EXAMPLE), alert recipients, retention, branding, identity for contracted guards, managed host, signing path, and repository owner.

## Reproducible build commands
```bash
npm ci && npm test && npm run build
npm run dist:mac     # on macOS arm64   → release/DSV-Security-Operations-0.1.0-mac-arm64.dmg (+ .zip)
npm run dist:win     # on Windows x64   → release/DSV-Security-Operations-Setup-0.1.0-x64.exe
```
Release CI writes `SHA256SUMS-*.txt` and `SIGNING-*.txt` beside the artifacts. Artifacts are kept 14 days in the private repository and are never public.


## Update: sign-in, worker credential, Ollama default, branding

Added (code + mock tests only, **not live-verified**): Connect to DSV (system-browser PKCE, pinned tenant, role resolution, encrypted token cache, offline window default 72 h / max 168 h, unsigned users refused for every reporting call), IT CLI (`import-profile`, `configure-worker`, `preflight`), Windows cert-store worker credential, briefing upload to SharePoint, Ollama on by default with health diagnosis, DSV logo/navy branding.

The Windows installer cross-build from Linux failed (`spawn wine ENOENT`); no Windows installer exists. The Mac DMG has not been built. See [LIVE_VERIFICATION_LOG.md](LIVE_VERIFICATION_LOG.md) for the full pending list. Nothing here is production-ready until that log shows live evidence.
