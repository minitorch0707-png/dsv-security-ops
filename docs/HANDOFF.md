# DSV Security Operations — setup & handoff (one page)

**Chain:** guard scans QR → phone checklist → submit → desktop app pulls it within ~5 min (no Import, no Sync, no Generate) → today's snapshot and week-to-date briefing update → final weekly HTML + PDF saved to a folder at the cutoff → *Ask about reports* answers with clickable record IDs. No Excel, no DSV IT, no Microsoft tenant, no cloud AI.

> **Urgent issue?** Guards phone or radio their supervisor immediately. The form is read later; it is not an alarm.

## Pilot vs. operational
| | Pilot (now) | Operational (after handoff) |
|---|---|---|
| Form | `https://dsv-shift-form.dsvpilot-46f8.workers.dev/f` | the manager's own Worker URL |
| Owner | project owner's Cloudflare account | the site manager's Cloudflare account |
| Label in app | yellow **PILOT DATA — test form, not operational** | green **Live** + the manager's label |
| Records | tests only — never mix with real records | real shifts |

The app reads the relay's label and shows it on every page. It **refuses** to pair a new form while the archive still holds records from another form (export first, then *Setup → Clear all records*).

## Install the desktop app (once)
Downloads: GitHub → **Releases** (latest `v…-pilot`). Check the file against `SHA256SUMS.txt`.
- **Windows x64:** run `DSV-Security-Operations-Setup-…-x64.exe`. Unsigned: SmartScreen → *More info → Run anyway*.
- **Mac (Apple silicon):** open the `.dmg`, drag the app to Applications. Unsigned/not notarized: the first time, right-click the app → **Open** → **Open**. If macOS says it is "damaged", run once in Terminal: `xattr -cr "/Applications/DSV Security Operations.app"` (daily use needs no Terminal).

## Connect the app to the form (once per computer)
1. The form owner makes a **pairing code** (single use, expires; nothing secret is shown afterwards):
   `npm run relay:pair-code -- --minutes 60 --label "Manager PC"` (from the repo, signed in with `npx wrangler login`).
2. App → **Setup → Connect the guard form**: paste the form address and the code → **Pair this computer**. An expired or already-used code is reported in plain words; make a new one. Guards never need a code. The app creates its own private key, keeps it in the OS secure store (Keychain / Windows DPAPI) and sends the relay only its hash.
3. The QR appears (**Open form / Copy link / Print QR**). Print it and post it at the guard station.
4. **Background job → Install** (Windows Task Scheduler / Mac LaunchAgent, every 5 min while you are logged on). **Final weekly PDFs folder** → choose (default `Documents/DSV Weekly Briefings`).
5. **Local AI (optional):** install Ollama from ollama.com, open it, then *Download approved model* (qwen3:4b, ~2.5 GB once) → **Test now**. Without it, everything still works; briefings say "template".
6. Test: submit one form named `… (TEST SUBMISSION)` from a phone, watch it arrive on its own, check it, then *Export archive* and *Clear all records* before real use.

## Handing the form to the site manager (ownership transfer)
1. Manager creates a free Cloudflare account. In `relay/`: `npx wrangler login`, `npx wrangler d1 create dsv-shift-form` (put the printed id into `wrangler.toml`), `npx wrangler d1 execute dsv-shift-form --remote --file schema.sql`.
2. Set `RELAY_LABEL` in `wrangler.toml` (no "PILOT"), then `npx wrangler deploy`. No feed secret is needed — computers are paired with codes.
3. On the app: *Export archive* (keep the pilot file), *Clear all records*, then pair with the new address + a code from step 2's account. Print the new QR and **remove the pilot QR** from the site.
4. Shut down the pilot: in the owner's account run `npm run relay:pair-code -- --config wrangler.pilot.toml --revoke-all` and delete the `dsv-shift-form` Worker and D1 database in the Cloudflare dashboard.
- Lost/replaced computer: `--revoke-all`, then re-pair the remaining computers.

## Two or more computers (e.g. the manager and the security supervisor)

Install the app on each computer and pair each one with **its own** pairing code (a code works once). Every
paired computer collects every form, so the briefings, morning handover, audit folder and follow-up log match.
Follow-up actions (acknowledge, assign, note, close) are shared: an item closed on the supervisor's computer
shows as closed on the manager's, with the supervisor's name and the time. Type your name in Setup → "Who uses
this computer" so it appears on your actions. Turn email on on one computer (if both have it on, each email is
still sent only once).

## Audit folder and email

- **Audit folder:** every form is saved automatically to `Documents/DSV Shift Forms/<year>/<month>/` as a dated PDF plus a JSON file with every answer. Setup → "Audit folder" shows it and can move it (for example to a shared drive).
- **Follow-up log:** the same folder holds `Follow-up log` (PDF, HTML, CSV): every problem from the form that reported it to the note that closed it. Close items in Issues with what was done (e.g. "Service came in, power to camera 2 restored") so the log shows the loop was closed.
- **Morning handover:** built every day at 06:00 (Setup → Email to change the time). Briefing → "Morning handover" shows it; a copy is saved in `Documents/DSV Weekly Briefings/Morning handovers`.
- **Email:** Setup → "Email": deficiency alerts and the weekly executive summary to you, the morning handover to the day supervisor. Off until turned on, and the form service needs email set up first (a domain + Resend; see `relay/README.md`).

## Every day
Nothing. Open the app to look: **Briefing** (Today / Week to date / Final weekly — Needs attention, Coverage, What changed, with a freshness chip and the reason for any empty / failed / pending state), **Issues needing attention**, and **Ask** (questions in your own words, with follow-ups and linked sources). Original submissions are in **Shift records**; connection, QR, shift times, background job and Local AI are in **Setup**.

*Guard names are self-reported. The archive stays on the computer; protect it with the account password and disk encryption. Anyone with the QR can submit; only paired computers can read responses.*
