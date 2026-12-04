# Windows x64: install, upgrade, uninstall, rollback, backup

> **Not yet verified on Windows.** The installer is built by CI on a native `windows-latest` runner. Installation, launch, upgrade and the Task Scheduler path have **not** been run on real Windows or an approved VM. Record that evidence in RELEASE_STATUS.md before any DSV use. The build is unsigned unless DSV signing credentials are configured; SmartScreen will warn on an unsigned build, and DSV deployment policy may block it.

## Install
1. Get `DSV-Security-Operations-Setup-<version>-x64.exe` and its `SHA256SUMS.txt` from the private release.
2. Verify: `Get-FileHash .\DSV-Security-Operations-Setup-<version>-x64.exe -Algorithm SHA256` must match.
3. Run the installer. It is an NSIS per-machine install to `C:\Program Files\DSV Security Operations` (you can change the folder). It registers the `dsvops://` link handler.
4. Start the app. It opens in the **DSV** environment for production users (`--env dsv`), or switch under Setup. Configure the tenant (Setup), sign in, then install the worker task ([WORKER.md](WORKER.md)).

Data lives under `%APPDATA%\DSV Security Operations\environments\<env>\` (`ops.sqlite` plus WAL). The worker task's service account has its **own** `%APPDATA%`. To share one database between the desktop and the worker on the same host, set the system environment variable `DSV_OPS_DATA_DIR` to a protected folder, e.g. `C:\ProgramData\DSV Security Operations`, with ACLs for the service account and the operators' group only.

## Upgrade
1. Disable the worker task: `schtasks /Change /TN "DSV Security Operations Worker" /DISABLE`.
2. **Back up** (below).
3. Run the new installer over the old one. Data folders are not touched. Database migrations run forward on first start and keep settings, snapshots, the outbox queue and leases.
4. Start the app, then check **Setup & health** and `--worker --env dsv health`.
5. Re-enable the task: `schtasks /Change /TN "DSV Security Operations Worker" /ENABLE`.

## Rollback
Migrations are forward-only. To roll back, disable the task, uninstall, install the previous version, **restore the pre-upgrade backup**, then re-enable the task. Do not open a newer database with an older build.

## Backup and recovery
- Stop the worker task (or run when idle), then copy `ops.sqlite`, `ops.sqlite-wal` and `ops.sqlite-shm` together, or use `sqlite3 ops.sqlite ".backup 'backup.sqlite'"`.
- Store backups under DSV retention policy, encrypted (BitLocker / approved share), **never** in Git or CI.
- SharePoint remains the system of record for intake. If the local database is lost, a fresh database re-syncs the Intake list from the beginning (clear the watermark), and weekly briefings regenerate. Published SharePoint briefings stay intact, and revisions continue from the library.

## Uninstall
Disable and delete the task (`schtasks /Delete /TN "DSV Security Operations Worker" /F`), then *Settings → Apps → DSV Security Operations → Uninstall*. Data folders are **kept** on purpose; delete them only under the retention policy. Remove the worker certificate and its app-registration entry when you decommission the host ([../m365/graph/APP_REGISTRATION.md](../m365/graph/APP_REGISTRATION.md)).


## See also
Step-by-step IT procedure: [IT_SETUP_AND_VERIFICATION.md](IT_SETUP_AND_VERIFICATION.md). Build the installer on Windows with `npm run dist:win` (or the GitHub release workflow); a Linux cross-build failed for lack of Wine. Unsigned builds are pilot-only.
