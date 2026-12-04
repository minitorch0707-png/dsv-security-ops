# Manager quick start

You need: your DSV work account, and the installer for your computer (Windows `.exe` or Mac `.dmg`) from DSV IT. No Terminal or special software is needed. Ask IT to confirm they have given your account a **Manager** (or **Viewer**) role.

## 1. Install and open
- **Windows:** double-click **DSV-Security-Operations-Setup-…-x64.exe** and follow the steps. Open **DSV Security Operations** from the Start menu. If Windows warns about an unknown publisher, the build is not code-signed yet: only continue if DSV IT told you to.
- **Mac:** open the **.dmg**, drag **DSV Security Operations** into **Applications**, then open it. The first time, if macOS says it can't verify the app, right-click the app → **Open** → **Open** (only if DSV IT gave you this build).

## 2. Connect your DSV account
1. On the welcome screen choose **Connect to DSV**.
2. Choose **Use the file provided by DSV IT**, or **Choose a setup file…** and pick the `deployment-profile.json` DSV IT sent you.
3. Choose **Connect with Microsoft**. Your browser opens Microsoft's sign-in page; sign in with your DSV work account and approve any prompt. Return to the app.
You never type a password into the app. If it says you need an administrator or a role, forward the message to DSV IT.

## 3. Check that everything works
Open **Setup & health** → **Test access**. You should see four results: **Account sign-in**, **SharePoint access**, **Guard intake flow**, **Worker availability**. Anything marked *Problem* shows what to ask IT.

## 4. Scan and test the guard form
Print the QR sign (**Setup & health → Print-ready QR sign**). On a phone, scan it, sign in with a DSV account, and submit a **test** checklist. Back in the app choose **Sync now** (Setup & health). The record appears under **Shift archive**, searchable by its ID (for example `DSV-BRA-20261203-02`).

## 5. Open the weekly briefing
**Weekly reports** shows each week's one-page briefing (published automatically Monday 13:00 once DSV confirms the roster). Click any ID in it to open the source record. **Export** saves a PDF. The header shows whether the wording came from **Local AI** or the **Deterministic template**; the facts are identical either way.

## If something looks wrong
- *"Sign in again"*: your session expired or access changed. Choose Connect.
- *Offline*: the app keeps showing cached records for up to 72 hours (the limit DSV set), then locks until you sign in again.
- *Urgent alert*: alerts arrive in the DSV Teams channel even when this app is closed.
