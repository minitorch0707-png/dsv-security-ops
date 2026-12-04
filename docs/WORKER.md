# Headless worker

The worker is the same application binary started with `--worker`. It needs no UI and no signed-in user.

```
"C:\Program Files\DSV Security Operations\DSV Security Operations.exe" --worker --env dsv cycle
```
From source: `npm run build:node && npm run worker -- --env dsv cycle`.

## One cycle
1. **Sync.** Pull intake from the configured source: `graph` (SharePoint listItem delta; the watermark is stored only after success), `import-folder` (approved CSV/JSON exports, the dry-run path while Graph approval is pending), or `demo-local`.
2. **Ingest.** Idempotent by `tenant|form|response`; repeat deliveries only increase `delivery_count`.
3. **Coverage.** Overdue missing slots become coverage exceptions and auto-resolve when a report arrives. Nothing is flagged before the go-live date.
4. **Acknowledgement reminders and outbox dispatch.** Failed deliveries back off. Uncertain deliveries wait for a person.
5. **Weekly publication.** This runs for every week from go-live whose cutoff (Monday 13:00 site time by default) has passed, up to `catchUpWeeks` (4) back. Each run takes a lease. The same input hash gives `unchanged`; changed input gives a new revision.
   - If sync is older than `staleSyncMinutes` (120), the DSV environment **holds** publication (`held_stale`) instead of publishing an incomplete week as normal. A manager can publish it anyway with a recorded reason (`--allow-stale`).
   - The DSV environment refuses to publish while the roster still uses **example** times.
6. **Heartbeat**, locally and to the SharePoint *DSV Worker Status* list. The Power Automate watchdog alerts if it goes silent.

Exit codes: `0` ok, `3` sync failed (other steps still ran), `2` usage error.

## Windows Task Scheduler (production target)
```powershell
& "C:\Program Files\DSV Security Operations\DSV Security Operations.exe" --worker --env dsv schedule --print windows --exe "C:\Program Files\DSV Security Operations\DSV Security Operations.exe" > task.xml
schtasks /Create /TN "DSV Security Operations Worker" /XML task.xml /RU "DOMAIN\svc-dsv-secops" /RP *
```
The task runs every 15 minutes and at boot (2-minute delay). It is set to *run whether user is logged on or not*, **IgnoreNew** (never two instances), **StartWhenAvailable** (catches up after downtime), WakeToRun, and a 30-minute limit with 3 restarts on failure.

Host requirements (DSV to confirm): always-on, managed, patched, does not sleep, has network access to Microsoft 365, and holds the worker certificate in `LocalMachine\My` with its private key readable only by the service account.

## macOS (local testing only)
`--worker --env demo schedule --print mac` prints a launchd agent. A sleeping laptop is **not** an unattended deployment.

## Health and recovery
```bash
npm run worker -- --env dsv health
```
The output covers sync (last success, watermark, error), heartbeat age, outbox counts, last publication and AI. The desktop shows the same under **Setup & health**.

- **Missed runs.** StartWhenAvailable plus catch-up publish every overdue week on the next run, marked `catch_up`.
- **Interrupted publication.** The lease expires (10 minutes) and the next run takes over. Because of the input hash, re-running is safe.
- **Graph auth failure.** Sync fails visibly (`lastError`) and publication is held as stale. Intake and alerts keep running in Microsoft 365. Fix the certificate or consent; **never widen scopes**.
- **Backlog after an outage.** Run `cycle` manually; it is idempotent.


## Credential (update)
On Windows the worker signs its Entra client assertion with a non-exportable key in the certificate store (`configure-worker --thumbprint ... --store LocalMachine`); the PEM-path mode is a macOS/testing fallback. Verify with `preflight`. Untested on real Windows.
