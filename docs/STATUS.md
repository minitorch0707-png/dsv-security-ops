# Verification status

What was actually run, and where. Anything not listed as PASS has **not** been proven.

| Item | Status | Evidence |
|---|---|---|
| Unit/integration tests (56) incl. Forms-export import, de-duplication, blank cells, date/time parsing, clear-test-data | PASS on Linux | `npm test` |
| Electron E2E on Linux (xvfb): live archive starts empty, import of a sample Forms-style .xlsx, re-import = 0 new, original file archived, one-page weekly PDF with missing shifts + flagged issue; demo mode kept separate | PASS on Linux | `test/e2e/desktop.e2e.mjs`, `weekly-briefing-live-e2e.pdf` |
| **Real Microsoft Form** built, scanned from a phone, submitted | **NOT DONE** | No Microsoft account/Forms authoring access from the build environment. `FORM_SETUP.md` has the exact questions and settings. |
| **Real Forms export** (.xlsx) imported | **NOT DONE** | The reader is tested only against files written by this repo's test helper, which follows the public .xlsx layout and the Forms column names. Real exports may differ (time zone of "Completion time", date cell format, extra columns). The import flags rows it cannot trust instead of guessing. **The first real test submission is the real proof.** |
| Time zone of Forms "Completion time" | **UNVERIFIED** | Default `America/Toronto`; adjustable in Setup & health. Check with the test submission. |
| **Real local Ollama** narration | **NOT DONE** | Not run in the build environment. Without Ollama the PDF is produced with template wording (tested). Run Setup → Test now and `npm run bench:ollama` on the Mac. |
| Mac app (arm64) | **BUILT, NOT RUN** | `.zip` cross-built on Linux, unsigned, never launched on a Mac. The `.dmg` can only be made on a Mac (`npm run dist:mac`). |
| Windows app (x64) | **BUILT, NOT RUN** | Portable `.exe` cross-built on Linux, unsigned, never launched on Windows. The installer (NSIS) could not be built here (Wine crashes in this container); build it on Windows with `npm run dist:win` or via the `release` workflow. |
| Code signing / notarization | NOT DONE | Mac: Gatekeeper warning (right-click → Open). Windows: SmartScreen warning (More info → Run anyway). |
| Phone QR scan of the printed sign | NOT DONE | Needs the real form link. The app generates the sign after you paste the link. |
