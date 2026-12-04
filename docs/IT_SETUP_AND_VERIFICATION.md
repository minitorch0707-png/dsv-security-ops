# DSV IT: setup and verification checklist

**Audience:** DSV IT / Microsoft 365 administrators. **Status of everything below: not yet executed in the DSV tenant.** The build environment had no tenant access, so no step here has live evidence yet. Tick each box only with evidence (screenshot, command output, run ID) and record it in [LIVE_VERIFICATION_LOG.md](LIVE_VERIFICATION_LOG.md). DSV owns all tenant infrastructure; nothing here asks for permissions beyond `Sites.Selected`-style grants.

Estimated effort: 1 admin day for steps 1–6, plus a half-day acceptance test with two guards (one weekday, one weekend) and one manager.

## 0. Decisions and preflight (before touching the tenant)
- [ ] Owning Microsoft 365 group and **two** designated owners (the form and flow belong to the group, not a person).
- [ ] Restricted SharePoint site (private, membership limited to security managers; guards have **no** access).
- [ ] Licensing: Microsoft Forms, Power Automate (standard connectors are sufficient: Forms, SharePoint, Teams), Teams.
- [ ] DLP policy allows Forms + SharePoint + Teams in one flow (Power Platform admin center → Data policies).
- [ ] Guard sign-in: every guard, **including contracted and weekend staff**, has a work account that can sign in to Forms on a phone (MFA method works on site; Conditional Access allows the posts' network/devices).
- [ ] Alert policy: which situations are urgent (defaults in `m365/power-automate/urgent-rule.expression.txt`), the Teams channel (a **standard** channel in a membership-restricted team), recipients, backups, escalation. Routine email stays **off**.
- [ ] Brampton roster confirmed: five shift definitions, start times, Friday/Sunday night cutover, holiday rules, weekly cutoff. **Production publication is refused until the roster's example flag is cleared** (docs/OPERATOR_RUNBOOK.md → Roster changes).
- [ ] Always-on managed Windows x64 host for the worker; installation/signing policy for the installers.

## 1. SharePoint site and lists
1. Create the restricted site (or confirm it).
2. Run `m365/sharepoint/Provision-DsvSecurityLists.ps1 -WhatIf`, review, then run it (PnP.PowerShell 2.x; admin-approved PnP app). It creates *DSV Shift Intake*, *DSV Shift Reports*, *DSV Security Exceptions*, *DSV Worker Status*, and the *DSV Security Briefings* library with versioning.
3. Capture the identifiers for the profile (Graph Explorer, signed in as an admin):
   - `GET /sites/{hostname}:/sites/{site-path}` → `id` = **siteId**
   - `GET /sites/{siteId}/lists?$select=id,displayName` → the four list IDs
   - `GET /sites/{siteId}/drives?$select=id,name` → the *DSV Security Briefings* **drive id**
- [ ] Evidence: list screenshots + the captured IDs.

## 2. Entra app registrations (details in [../m365/graph/APP_REGISTRATION.md](../m365/graph/APP_REGISTRATION.md))
- [ ] **Desktop app** (public client, single tenant, PKCE, no secret): delegated `Sites.Selected` + `User.Read`; **Assignment required = Yes**.
- [ ] **App roles** on the desktop registration: `Ops.Viewer`, `Ops.Manager`, `Ops.Admin` (Users/groups). Assign the managers' security group(s). A user with no role is refused by the app after sign-in.
- [ ] **Admin consent** for the desktop app (Sites.Selected, User.Read only). Do not widen scopes to resolve a consent problem; if consent fails, send the error text to the project owner.
- [ ] **Worker app** (confidential, single tenant): **certificate only, no secret**; application `Sites.Selected`; site grant `read` on Intake, `write` on the other lists/library.
- [ ] Grant the selected resources (site grant per APP_REGISTRATION.md §2). Verify the desktop user also has SharePoint membership on the site (delegated access is the intersection of both).
- [ ] Capture `tenantId`, `desktopClientId`, `workerClientId`.

## 3. Microsoft Form (details in [../m365/forms/AUTHORING_GUIDE.md](../m365/forms/AUTHORING_GUIDE.md))
- [ ] Created **inside the group**; *Only people in my organization can respond*; **Record name ON**; **One response per person OFF**; shuffle OFF.
- [ ] Questions, branching and options exactly per the guide; then run one test response and record every question ID in `m365/forms/mapping-manifest.v1.json`.
- [ ] Responder link captured → `formUrl`.

## 4. Power Automate flows (details in [../m365/power-automate/INTAKE_FLOW.md](../m365/power-automate/INTAKE_FLOW.md), [HEARTBEAT_FLOW.md](../m365/power-automate/HEARTBEAT_FLOW.md))
- [ ] Intake flow built in a **solution**, connections owned by the service/owner account, concurrency 1, idempotency check + unique `IdempotencyKey` column.
- [ ] Urgent rule pasted from `urgent-rule.expression.txt` (regenerate with `npm run kit` after any rule change).
- [ ] Teams post goes to the approved **standard channel**; no raw guard notes in the card.
- [ ] Heartbeat watchdog flow built (60 minutes of worker silence → alert).

## 5. Deployment profile (non-secret)
1. Copy `m365/graph/deployment-profile.example.json` → `deployment-profile.json` and fill every value from steps 1–3. It must contain **no secrets** (the app rejects anything that looks like one).
2. Validate on any computer with the app installed:
   `"DSV Security Operations.exe" --worker --env dsv import-profile deployment-profile.json --dry-run`
3. Distribute it to managers **either** by emailing the file (they choose it on the Connect screen) **or** by placing it where the app finds it automatically:
   - Windows: `%ProgramData%\DSV Security Operations\deployment-profile.json`
   - macOS: `/Library/Application Support/DSV Security Operations/deployment-profile.json`

## 6. Windows worker host
Run in an elevated prompt on the host. `SVC` = the dedicated service account for the task (not a person; "Log on as a batch job"; no interactive logon).
1. **Install** the Windows installer (per-machine). Verify the SHA-256 against the release `SHA256SUMS`.
2. **Certificate:** create it in the machine store with a **non-exportable** key (or enrol from DSV PKI):
   `New-SelfSignedCertificate -Subject "CN=DSV-SecOps-Worker" -CertStoreLocation Cert:\LocalMachine\My -KeyExportPolicy NonExportable -KeySpec Signature -KeyLength 3072 -NotAfter (Get-Date).AddMonths(12)`
   Export **only** the public `.cer` and upload it to the worker app registration. Grant **SVC** read access to the key (certlm.msc → the certificate → All Tasks → Manage Private Keys).
3. **Configure the service account's copy of the app** (run as SVC, e.g. `runas /user:DOMAIN\SVC cmd`):
   ```
   "C:\Program Files\DSV Security Operations\DSV Security Operations.exe" --worker --env dsv import-profile C:\path\deployment-profile.json
   "C:\Program Files\DSV Security Operations\DSV Security Operations.exe" --worker --env dsv configure-worker --thumbprint <SHA-1 thumbprint> --store LocalMachine
   "C:\Program Files\DSV Security Operations\DSV Security Operations.exe" --worker --env dsv preflight
   ```
   `preflight` must end with `"allRequiredPassed": true` (profile, certificate, Graph token, intake read, heartbeat write, library reachable). Save the JSON output as evidence. Ollama is reported but optional.
4. **Scheduled task** per [WORKER.md](WORKER.md) (run whether the user is logged on or not, as SVC). Reboot once and confirm the heartbeat resumes.
5. **Data folders:** the worker (as SVC) and each manager keep **separate local caches**; SharePoint is the shared system of record, so there is no shared writable database. Do not set `DSV_OPS_DATA_DIR` to a shared folder.
6. **Ollama (optional but on by default):** install the approved Ollama package for the machine, set `OLLAMA_NO_CLOUD=1` and `OLLAMA_HOST=127.0.0.1:11434` as system variables, install it as a service/auto-start for **SVC**'s session, and provision `qwen3:4b` ([OLLAMA.md](OLLAMA.md)). If Ollama is absent the briefing still publishes, labelled *Deterministic template*.

## 7. Live acceptance test (record evidence for each; use clearly labelled TEST records)
| # | Test | Evidence |
|---|---|---|
| 1 | Print the QR sign (`npm run signage -- --url <formUrl> --label "<post>"`) at full size; scan it with a real phone | photo + form screenshot |
| 2 | A weekday guard signs in, submits a start-of-shift checklist; a weekend guard does the same | SharePoint Intake items (responder, `SubmittedAtUtc`, source) |
| 3 | The record appears in a manager's app (Sync now) with the correct responder, timestamp and shift | app screenshot, display ID |
| 4 | The same guard submits two different shifts | both accepted |
| 5 | Resubmit the same flow run → no duplicate (idempotency) | flow run history + Intake count |
| 6 | **Urgent test outage** (CCTV → Issue found) with the **desktop app and Ollama closed** | Teams post timestamp + flow run |
| 7 | Replay the run → no second normal alert; force a Teams failure → `AlertState = failed` is visible | list view *Alert failures* |
| 8 | A correction and a late (next-day) submission become traceable revisions | record revisions, briefing revision |
| 9 | Unauthorised account / non-manager is denied (form, list, app) | screenshots |
| 10 | Worker publishes the weekly briefing with Ollama **running**, then again with it **stopped**: both publish; modes labelled | two library files, mode shown in header |
| 11 | Briefing source links open the right records in the app | click-through |
| 12 | Interrupt the worker (stop the task / power off), recover → catch-up publishes missed weeks once; heartbeat watchdog alerted | task history, library files |
| 13 | Manager Sync now / Test access shows four green checks | screenshot of Setup & health |
| 14 | Windows installer: install, launch, upgrade keeping data, uninstall | VM or device notes |
| 15 | Guard escalation fallback (outside this app) works during a Forms outage | procedure confirmed |

## 8. Hand-back
Send the project owner: the filled profile (no secrets), the preflight JSON, the evidence list above, and any failures with exact error text.
