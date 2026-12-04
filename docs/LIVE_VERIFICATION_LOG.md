# Live verification log

Honest status as of the build in this repository. "PASS" means observed on the real target. Mocks, unit tests and configured-but-unrun workflows are **not** live evidence. The build environment (Linux container) had no DSV tenant access, no credentials, no Mac or Windows runtime and no Ollama run.

| Area | Item | Status | Evidence / what is needed |
|---|---|---|---|
| Code | Typecheck, unit/integration tests (mocks, fixtures), Electron E2E on Linux/xvfb (demo flow, first-run chooser, unsigned DSV session refusal) | PASS (Linux only) | CI + `npm test`, `test/e2e/desktop.e2e.mjs` |
| Code | Auth lifecycle against a **mock** MSAL (connect, wrong tenant, no role, consent denied, cancel, revocation, role removal, offline window, restart, no secure storage) | PASS (mock) | `test/auth.test.ts` |
| Code | Windows cert-store client assertion contract against a local RSA key | PASS (contract only) | `test/worker-cred.test.ts`; the PowerShell/CNG path has **not** run on Windows |
| Code | IT CLI `import-profile`, `configure-worker` on Linux; `preflight` fails honestly without a cert store | PASS (Linux) | CLI output |
| Mac | `npm ci`, `npm test`, `npm start` | PASS earlier (owner reported 50 tests + typecheck, app opens) | Re-run after this change set: PENDING |
| Mac | DMG build (`npm run dist:mac`), install by double-click, Gatekeeper behaviour | PENDING | Must be built on a Mac; unsigned until DSV supplies Developer ID + notarization |
| Windows | Installer build | **FAILED here** | Linux cross-build stopped with `spawn wine ENOENT` (electron-builder needs Wine for the NSIS step). Build with `npm run dist:win` on a Windows machine or the GitHub `release` workflow (windows-latest). No installer exists yet. |
| Windows | Install, upgrade preserving data, uninstall, Task Scheduler as service account, boot catch-up, cert-store signing | PENDING | IT_SETUP_AND_VERIFICATION §6–7 #12, #14 |
| Ollama | Real model run (`qwen3:4b`) on Mac/Windows/Linux, benchmark, offline | PENDING | The 1.6 GB Linux runtime download was not executed here. Run `npm run bench:ollama` after installing Ollama and `ollama pull qwen3:4b` |
| Ollama | Briefing publishes when Ollama is down | PASS (unit test with a dead endpoint) | `test/ai-publish.test.ts`; live variant PENDING (acceptance #10) |
| M365 | Entra apps, roles, consent, Sites.Selected grants | PENDING | Tenant admin (IT §2) |
| M365 | SharePoint site/lists/library | PENDING | IT §1 |
| M365 | Form, flow, Teams urgent alert, heartbeat watchdog | PENDING | IT §3–4 |
| M365 | Real sign-in from the installed app; Test access four checks | PENDING | IT §5, acceptance #13 |
| M365 | Guard scan → record in SharePoint → manager app; outage alert with apps closed; dedup/correction/late data; denied reads; briefing links | PENDING | acceptance #1–12 |
| Business | Approved Brampton roster and weekly cutoff | PENDING | Live publishing stays refused until the example-roster flag is cleared |
| Brand | Palette/typography/icon treatment confirmed in DSV Brand Portal | PENDING | The app icon is a pilot treatment (white mark on navy) |

## IT actions needed to unblock (nothing below was done)
1. Tenant admin: create the two Entra app registrations, app roles, admin consent, and the Sites.Selected grants.
2. Create the restricted SharePoint site and run the provisioning script; supply site/list/drive IDs.
3. Create the group-owned Form, the intake and heartbeat flows, and the Teams channel.
4. Provision the Windows worker host, a service account, a non-exportable certificate, and run `preflight`.
5. Provide the approved Brampton roster and cutoff.
6. Provide Apple Developer ID and a Windows code-signing certificate (or accept pilot-only unsigned builds).
7. Run the live acceptance table and record results here.
