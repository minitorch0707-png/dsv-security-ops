# DSV Security Operations — one-page guide

**What happens:** a guard scans the QR, submits the checklist on their phone, and it shows up in the app by itself. Today's snapshot and the week-to-date briefing update as responses arrive; the final weekly briefing and PDF are saved automatically at the cutoff.

> **Urgent problem?** Guards must phone or radio their supervisor *immediately*. The form is read later and is **not** an alarm.

## One-time setup
1. **Deploy the form** (about 10 minutes, free Cloudflare account): follow `relay/README.md`. You end with a form address; the owner then makes a single-use **pairing code** (`npm run relay:pair-code`).
2. **Install the app** — Windows: run the `…Setup…x64.exe` installer (SmartScreen: *More info → Run anyway*; unsigned). Mac: open the `.dmg`/`.zip` (see the Mac note in `docs/STATUS.md`).
3. Open **Setup & health → Hosted form**: paste the address and the pairing code → **Pair this computer**. The **QR appears immediately** with **Open form**, **Copy link**, **Print QR**. Print and post it.
4. **Shift times:** enter your real start times and **Confirm** (briefings are blocked until you do).
5. **Background job → Install** so collection and briefings continue with the window closed.
6. **Local AI** (optional): install Ollama, **Download approved model**, **Test now**. Without it, briefings use the template and say so.
7. Submit one test from a phone (name it `… (TEST SUBMISSION)`), watch it arrive, then **Export archive** and **Clear all records**.

Ownership transfer, pilot vs. operational, revoking computers: see [HANDOFF.md](HANDOFF.md).

## Every day
Nothing. Open the app to see **Status** (record sources, last successful sync, next scheduled run, reasons for any empty/failed state), the **live daily and week-to-date briefings**, **Ask about reports**, and the latest **final weekly briefing** (**Export PDF** saves an existing one). **Export archive** saves the complete record as JSON.

*Guard names are self-reported. The archive stays on this computer; protect it with the account password and disk encryption. The form address is public to anyone with the QR; only paired computers can read the responses.*
