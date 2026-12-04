# Verification status

What was actually run, and where. Anything not marked PASS has **not** been proven. Nothing below involved a real phone or a person at a Windows PC.

| Item | Status | Evidence |
|---|---|---|
| Unit/integration tests (70): relay privacy/validation/idempotency/rate limit, relay→app sync, live briefings, final weekly + catch-up, chat grounding/fallback/read-only, archive export, background generators | PASS (Linux, CI) | `npm test`, `ci` workflow |
| Electron E2E (Linux/xvfb): empty start → connect → QR (Open form/Copy link/Print QR) → **phone-viewport submission on the hosted form** → automatic sync → live daily + week-to-date → Ask with sources + honest unknown | PASS (Linux, CI) | `test/e2e/desktop.e2e.mjs` |
| **Windows x64 installer** built and silently installed on a real `windows-latest` runner | PASS (CI runner) | `windows-verify` workflow |
| Windows **Task Scheduler** job created by the app; the real scheduler launched the installed exe with **no app window** and it ingested 2 HTTP submissions from the relay (task Last Result 0) | PASS (CI runner) | same run |
| Windows **catch-up**: submissions arrived while nothing ran; a fresh process (simulated clock after the weekly cutoff, test-only switch) ingested them, published the final weekly(s) and saved **HTML + PDF** | PASS (CI runner; the clock was simulated, not a real reboot or real week) | same run, evidence artifact |
| Mac arm64 DMG/zip built on a real macOS runner; built app run headless against a local relay (ingested, live briefings built); LaunchAgent install/remove worked | PASS (CI runner) | `mac-verify` workflow |
| **Relay deployed to Cloudflare**, working public form URL + QR | **NOT DONE** | No Cloudflare account/credentials here. Deploy per `relay/README.md` (the Worker/D1 host code is written but only the Node host of the same handler was run). |
| **Real phone** scan + submit | **NOT DONE** | Needs the deployed form. Phone-sized browser emulation only. |
| Windows test on a person's PC / VM including real reboot | **NOT DONE** | CI runner only; "restart" = new process. Task runs only while the user is logged on. |
| Microsoft Forms demo (Anyone can respond) + QR/duplication link | **NOT DONE** | Needed a signed-in Microsoft Forms browser session, which was not provided. |
| Real local Ollama narration / chat | **NOT DONE** | No Ollama here. Template fallback and chat fallback are tested; run Setup → Local AI → Test now. |
| Code signing / notarization | NOT DONE | Windows SmartScreen and macOS Gatekeeper warnings. Mac needs `xattr -cr` + ad-hoc `codesign` (see release notes). |
| Windows PDF through the real exe | PASS (CI runner) | evidence PDFs |
