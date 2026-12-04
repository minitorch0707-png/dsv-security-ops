# Message to forward to DSV IT

**Subject: DSV Security Operations (Brampton) – setup needed for the guard form pilot, and what to send back**

Hello,

The DSV Security Operations pilot for DSV Road, Brampton has been approved. The software is built and tested against simulated Microsoft services only. It has not been connected to our tenant, because the builder does not have admin access. Please set up the items below, using a dedicated restricted SharePoint site, and send back the items in section B. The step-by-step guide is `docs/IT_SETUP_AND_VERIFICATION.md` in the project, and the scripts are in the `m365/` folder.

**A. Please set up (about one admin day)**
1. **Owner group + restricted SharePoint site** (private; guards do not need site access). Run `m365/sharepoint/Provision-DsvSecurityLists.ps1` to create the Intake, Reports, Exceptions and Worker Status lists and the Briefings library.
2. **Microsoft Form inside that group**, built from `m365/forms/AUTHORING_GUIDE.md`: organization-only responses, record names ON, one-response-per-person OFF. Send me the responder link, which becomes the QR code.
3. **Power Automate intake flow** (`m365/power-automate/INTAKE_FLOW.md`): Form response to SharePoint Intake list, with urgent items posted to a standard Teams channel you choose. Mark the flow clearly as TEST until go-live.
4. **Entra app registration for the desktop app** (public client, single tenant, PKCE): delegated Sites.Selected and User.Read, admin consent, app roles Ops.Viewer, Ops.Manager and Ops.Admin, and Assignment required = Yes. Assign the manager group (my dad's account, and mine if approved) to Ops.Manager. Grant the app access to the site (`m365/graph/APP_REGISTRATION.md`).
5. **Guard sign-in test accounts**: one work account for a weekday test and one for a weekend test, able to sign in to Forms from a phone.
6. **Approve** local Ollama on managers' Macs (loopback only, model qwen3:4b), or tell us if it is not allowed.
7. Confirm the Brampton **roster and weekly cutoff** (five shifts, start times, Friday/Sunday night cutover).

**B. Please send back (no secrets, no passwords, no keys)**
- Tenant ID (GUID) and the desktop app's Application (client) ID
- SharePoint site URL and the Graph site ID, the four list IDs, and the Briefings library drive ID
- The Form's responder link
- Confirmation that the app roles are assigned, and which account holds which role
- The name of the Teams channel receiving alerts
- The roster/cutoff decision, and any Conditional Access or DLP restrictions that blocked a step (with the error text)
- Or simply the filled `deployment-profile.json` (template: `m365/graph/deployment-profile.example.json`). It must not contain secrets.

**C. Then**
I will install the Mac app, choose "Connect to DSV" and sign in, submit one clearly labelled TEST checklist from a phone via the QR code, confirm it appears in SharePoint and in the app, and generate a one-page briefing with local Ollama. I will report the results back to you.

Thank you.
