# Security and data handling

- **Standalone and offline by design.** The app talks to no cloud service. Its only network use is optional: asking your own local Ollama (loopback only) to phrase highlights. There is no Microsoft sign-in, no SharePoint, no telemetry.
- **Data stays on this computer.** Imported responses, briefings and the audit log live in one SQLite file in the app's data folder (Mac: `~/Library/Application Support/DSV Security Operations/environments/dsv/`; Windows: `%APPDATA%\DSV Security Operations\environments\dsv\`). The Excel files you import are copied there verbatim. Protect them with the computer's own account password and disk encryption (FileVault / BitLocker). The app has no separate login: anyone who can open it on your account can see the archive.
- **Guard identity is self-reported.** The form uses "Anyone can respond", so the guard name/ID is whatever was typed. The app labels it *self-reported*. Anyone who obtains the QR link could submit; treat entries accordingly and review unfamiliar names.
- **The form is not an alarm.** The app only sees responses after you import them. The sign and form tell guards to phone their supervisor directly for urgent issues.
- **Original rows are kept**, imports never overwrite, and a response that reappears with a different time is flagged, not silently replaced.
- **PDF briefings** carry no app account requirement; they are ordinary files. They mark internal-only and contain guard notes, so share them only with the intended managers.
- **Demo data** exists only behind a developer flag (`--env=demo`) and a separate database; the shipped app never creates it.
