# Security and data handling

- **Public vs private.** Anyone with the QR/link can open the form and submit (self-reported identity). Nobody can *read* responses without the feed key: `/api/feed` requires `Authorization: Bearer <key>` (constant-time compare; refused if unset or shorter than 24 chars). There is no listing page.
- **Feed key.** Stored as a Cloudflare Worker secret and, on the desktop, in the OS encrypted store (Electron `safeStorage`: DPAPI / Keychain). Never in the repo, config, or database; never returned to the UI. Rotate with `wrangler secret put FEED_TOKEN` and re-enter it in Setup.
- **What the relay stores:** the submitted answers, a server-stamped receipt time, a hashed IP bucket for rate limiting (not exposed by the feed), and the user agent. It is a buffer; the desktop archive is the record. Delete old rows from D1 when you no longer need them there.
- **Abuse limits:** server-side schema validation, 32 KB body cap, same-origin only, honeypot, per-IP rate limit, idempotent retries. Not a substitute for a real alarm.
- **Data on the computer** (SQLite + saved briefings): Mac `~/Library/Application Support/DSV Security Operations/environments/dsv/`; Windows `%APPDATA%\DSV Security Operations\environments\dsv\`. Protect with the account password and FileVault/BitLocker. The app has no separate login.
- **Ask about reports** is read-only and local: retrieval in code, optional loopback-only Ollama, answers rejected unless every cited ID was retrieved.
- **Export archive** contains guard-written text and original submissions; treat the file as sensitive. It contains no credentials.
- **Briefings/PDFs** are internal-only; share with intended managers.
- **Background job** runs as the current user, only while logged on, no administrator rights, no stored password.
- **Repository hygiene:** `scripts/data-guard.mjs` fails CI if databases, secrets, models or real reports are tracked.
