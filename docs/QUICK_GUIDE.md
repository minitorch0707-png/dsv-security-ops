# DSV Security Operations — one-page guide

**What it does:** guards scan one QR code and fill in a Microsoft Form on their phone. Once a week you download the responses from Forms, import them here, and click one button to get a one-page PDF briefing that anyone can open.

> **Urgent problem?** Guards must phone or radio their supervisor *immediately*. The form is read later and is **not** an alarm.

## First-time setup (once)
1. **Install** — Mac: open the `.dmg`, drag the app to Applications, then right-click → **Open** the first time (it isn't Apple-notarized). Windows: double-click the `.exe` (SmartScreen: *More info → Run anyway*).
2. **Make the form** in your Microsoft account by following `FORM_SETUP.md` (about 25 minutes; set to *Anyone can respond*).
3. In the app go to **Setup & health**: paste the form link → **Save link** → **Print-ready QR sign (PDF)**. Print and post it.
4. In **Setup & health → Shift times**, enter your real shift start times and **Confirm**.
5. Install **Ollama** (ollama.com/download), then **Setup & health → Local AI → Download approved model → Test now**. (Optional: without it the PDF still works, with template wording.)
6. Do one **test submission** from a phone (name it `… (TEST SUBMISSION)`), import it (below), check the time looks right, then **Setup & health → Clear all imported records**.

## Every week
1. In Microsoft Forms open your form → **Responses → Open in Excel** (downloads an `.xlsx`).
2. In the app click **Import Forms Responses** and pick that file. (Safe to import the same or an overlapping file again — duplicates are skipped.)
3. Pick the week and click **Create weekly PDF**. Save it, open it, email it. The recipient needs no account.

## Where to look
- **Overview** — this week's missing shifts, flagged issues, the latest briefing.
- **Shift archive** — search by date or shift; open any record to see the guard's original answers.
- **Exceptions** — flagged issues and what's been done.

*Guard names are self-reported. Data stays on this computer; protect it with your account password and disk encryption.*
