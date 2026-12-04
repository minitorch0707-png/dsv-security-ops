# DSV Security Operations — one-page guide

**What happens:** a guard scans the QR, submits the checklist on their phone, and it shows up in the app by itself. Today's snapshot and the week-to-date briefing update as responses arrive; the final weekly briefing and PDF are saved automatically at the cutoff.

> **Urgent problem?** Guards must phone or radio their supervisor *immediately*. The form is read later and is **not** an alarm.

## One-time setup
1. **Deploy the form** (about 10 minutes, free Cloudflare account): follow `relay/README.md`. You end with a form address; the owner then makes a single-use **pairing code** (`npm run relay:pair-code`).
2. **Install the app** — Windows: run the `…Setup…x64.exe` installer (SmartScreen: *More info → Run anyway*; unsigned). Mac: open the `.dmg`/`.zip` (see the Mac note in `docs/STATUS.md`).
3. Open **Setup → Connect the guard form**: paste the address and the pairing code → **Pair this computer**. If the code is expired or already used, the screen says so — ask the form owner for a new one. Guards never need a code. The **QR appears immediately** with **Open form**, **Copy link**, **Print QR**. Print and post it.
4. Nothing to set up for shifts: each shift's checklist is due by the end of that shift (plus 1 hour).
5. **Background job → Install** so collection and briefings continue with the window closed.
6. **Local AI** (optional): install Ollama, **Download approved model**, **Test now**. Without it, briefings use the template and say so.
7. Submit one test from a phone (name it `… (TEST SUBMISSION)`), watch it arrive, then **Export archive** and **Clear all records**.

Ownership transfer, pilot vs. operational, revoking computers: see [HANDOFF.md](HANDOFF.md).

## Every day
Nothing to do. When you want to look, the app has three main places:
- **Briefing** (opens first) — tabs **Today / Week to date / Final weekly**. Three bullets: **Needs attention** (the top issue, when, owner, status), **Coverage** (expected vs submitted, missing, still due) and **What changed** (new, happened before, resolved, next step). The tiles show the counts; every ID is a link to the shift record. **Show full detail** opens the same page as the PDF; **Export PDF** saves it. The chip at the top says how fresh it is.
- **Issues needing attention** — each open problem in the guard's words, its status and owner; acknowledge, assign, add notes, resolve.
- **Ask** — type a question in your own words, e.g. *What needs my attention right now?*, *Which shifts didn't submit last weekend?*, *Has this lighting issue happened before?*, then *What was done about it?* Counts come from the records; answers link to their sources and say plainly when the records don't establish something.

**Shift records** holds every original submission; **Setup** holds the form connection, QR, shift times, background job, Local AI and **Export archive**.

*Guard names are self-reported. The archive stays on this computer; protect it with the account password and disk encryption. The form address is public to anyone with the QR; only paired computers can read the responses.*
