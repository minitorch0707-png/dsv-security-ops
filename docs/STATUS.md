# Verification status

What was actually run, and where. Anything not marked PASS has **not** been proven. "CI runner" means a GitHub-hosted virtual machine, not a person's computer.

## Passed
| Item | Where | Evidence |
|---|---|---|
| Unit/integration tests (79): one-minute briefing (order, coverage, what changed), Ask (dates, weekends, follow-ups, history, actions, compare, honest unknowns, Ollama rewording checks), overlapping cycles; relay privacy, validation, idempotency, rate limit, pairing; relay→app sync; live briefings; final weekly + catch-up; chat grounding/fallback/read-only; archive export | Linux (CI) | `npm test`, `ci` workflow |
| Electron E2E: empty start → connect → QR (Open form/Copy link/Print QR) → phone-viewport submission → automatic sync → live daily + week-to-date → Ask with sources + honest "not in the records" | Linux (CI) | `test/e2e/desktop.e2e.mjs` |
| **Relay deployed on Cloudflare** (pilot + separate CI relay); form 200, feed 401 without/with a wrong key, no listing route, bad pairing code refused, label shown | Cloudflare (real) | `https://dsv-shift-form.dsvpilot-46f8.workers.dev/f` |
| **Full chain against the real Cloudflare relay:** pairing code → app paired (code refused on reuse) → phone-viewport submission on the hosted form → **arrived by the app's own 5-min schedule (301 s), no Import/Sync click** → shift, gate issue, source `hosted-form`, self-reported name and server receipt time (Δ 0 s) all matched → live briefings → Ask cited the record ID | Linux Electron + real Cloudflare CI relay | [`docs/evidence/2026-12-04-live-relay/`](evidence/2026-12-04-live-relay/) |
| **Walkthrough on the INSTALLED Windows app** (synthetic data): briefing opens first with the urgent gate issue on top → week coverage tiles → Issues page → original record opened from the briefing link → Ask: attention, "What was done about it?", lighting happened before, last weekend's missing shift, honest "not established" → Export PDF → **1 page** | Windows (CI runner) | `windows-verify` → `windows-walkthrough` artifact (screenshots + PDF) |
| Same walkthrough on the Linux dev build | Linux | `npm run walkthrough` |
| Windows x64 installer built and silently installed | Windows (CI runner) | `windows-verify` workflow |
| Windows **Task Scheduler** job created by the app; scheduler launched the installed exe with **no window**, ingested relay submissions (Last Result 0) | Windows (CI runner) | same run, `windows-test-evidence.zip` in the release |
| Windows **catch-up**: submissions while nothing ran; fresh process after the cutoff (simulated clock, test-only switch) ingested them and saved final weekly **HTML + PDF** | Windows (CI runner) | same |
| Mac arm64 DMG/zip built; built app run headless against a relay (ingested, live briefings); LaunchAgent install/remove | macOS (CI runner) | `mac-verify` workflow |
| Installers in a release built from one commit, with SHA-256 sums | GitHub | Releases → `SHA256SUMS.txt` (`publish-release` workflow checks both runs passed on the same commit) |

## Needs a live check (not yet done)
| Item | Who / where | How |
|---|---|---|
| **Real phone** scan + submit on the pilot form | owner, phone | scan the pilot QR, name `… (TEST SUBMISSION)` |
| **Mac app on the owner's Mac**: install the DMG, pair, see the phone test arrive with no clicks, open record / daily / week-to-date | owner, Mac | [HANDOFF.md](HANDOFF.md) |
| **Real local Ollama** narration + chat (model name, connection, last successful run) | owner, Mac | Setup → Local AI → Download approved model → **Test now**; then Ask. Ollama could not be run in the build environment; template/fallback paths are tested |
| Windows: phone submission arriving **with the window closed** on a real PC | person at a Windows PC/VM | install, pair, Background job → Install, close the window, submit from a phone, check within 5–10 min |
| Windows: **real restart** catch-up (CI only started a new process) | Windows PC/VM | submit while the PC is off/logged out; log in; it catches up within 5 min |
| Windows: Ollama reachable from the background job (runs as the logged-in user) | Windows PC/VM | Ollama running, window closed, check "Wording last run" |
| Windows: **upgrade in place keeps data** (install v0.3.1 over an older version) | Windows PC/VM | records, pairing and settings survive |
| Final weekly PDF at the real cutoff (not a simulated clock) | either | leave it running over a cutoff |
| Microsoft Forms demo | — | not done: no signed-in Microsoft Forms session was available. Not needed for the core chain |

## Not done by design
- **Code signing / notarization:** none. Windows SmartScreen and macOS Gatekeeper warn on first open (see HANDOFF.md).
- **No cloud model** is ever used; the Claude API is not used by the app.
