# Development setup and Mac demo quick start

## Prerequisites
- Node.js **22.x or newer** (the Electron runtime bundles Node 24; the worker/tests use the built-in `node:sqlite`, so there are no native modules to rebuild).
- macOS 14+ on Apple Silicon for the Mac demo; Windows 10/11 x64 for the Windows target; Linux works for development and CI.
- Optional: Ollama for local narration ([OLLAMA.md](OLLAMA.md)). Everything works without it.

## First run
```bash
npm ci
npm test
npm start
```
The app opens in the **DEMO** environment (yellow badge). The demo data folder is shown under **Setup** (macOS: `~/Library/Application Support/DSV Security Operations/environments/demo`).

## Mac demo script (≈10 minutes, all synthetic)
1. **Setup → Load synthetic data.** This loads the prior week, the example week of 23 Nov 2026, and the current week up to now.
2. **Reports.** Open `DSV-BRA-W-2026-11-23`: 19 expected / 17 on time / 1 late / 1 missing, one incomplete inspection, and one recurring lighting issue grouped as a single case. Click any source ID to jump to the record.
3. **Archive → Calendar.** Pick a day and open a slot. **Record** shows the normalised view, the verbatim guard text, history and raw payload, and you can print or export.
4. **Phone form.** In Setup, open the demo form link (or enable *LAN preview* and scan the QR with a phone on the same network, synthetic data only). Submit a start-of-shift checklist with **CCTV → Issue found**. An urgent alert lands in the demo channel and the case appears under **Exceptions** within seconds. Submit a second, different shift as the same guard: both are accepted.
5. **Exceptions.** Acknowledge, assign and resolve the case with a note. The history is preserved.
6. **Failure drills.** Setup → *Simulate demo alert channel → Times out*, then submit another urgent item. The outbox shows **uncertain** and asks for reconciliation; it does not retry blindly.
7. **Headless.** Quit the app and run `npm run worker -- --env demo cycle` twice: the second run reports `unchanged`.

Reset only the demo: `npm run demo:reset`.

## Running the worker
```bash
npm run build:node
npm run worker -- --env demo health
npm run worker -- --env demo preview --cadence daily --period 2026-11-28 --out /tmp/daily.html
```
See [WORKER.md](WORKER.md) for production scheduling.

## Tests
- `npm test`: roster/DST, normaliser, ingest idempotency, collisions, corrections, rules, coverage, the facts of the one-page report, AI validation and fallback, publication and revisions, CSV injection, and the Microsoft 365 kit contract.
- `npm run e2e`: drives the packaged-style Electron app and a phone-sized browser (needs a display; on Linux use `xvfb-run -a npm run e2e`).
