# Security and data handling

## Identity
- Guards sign in to Microsoft Forms with their **DSV work account** (*Only people in my organization*, *Record name ON*). A public or anonymous form, a shared login, or a typed name alone **does not** satisfy identity requirements. Contracted and weekend guards need approved accounts; this is a go-live item.
- Desktop users sign in with Entra ID (PKCE, single tenant, pinned GUID, assignment required). Before sign-in the DSV environment is **viewer-only**. The demo environment uses a synthetic all-roles user.
- The worker uses a certificate credential on a managed host (see m365/graph/APP_REGISTRATION.md). **No client secret exists anywhere.**

## Least privilege
`Sites.Selected` / `Lists.SelectedOperations.Selected`, granted per resource. Scopes are never widened to get around a consent problem. Guards have no access to the lists; managers read; only the flow writes intake; only the worker writes derived lists.

## Data minimisation and retention
- Alerts and briefings carry IDs, categories and links, **not raw guard notes**. Raw notes stay in the restricted Intake list and the local record view.
- Routine email is **off** and cannot be enabled in this build. The weekly push is off by default.
- Local data is per environment, in SQLite with file mode 600. On Windows it is protected by profile/ProgramData ACLs and BitLocker. Retention follows DSV policy (go-live item).

## What never enters Git, CI logs or artifacts
Real scans/PDFs/exports, signatures, guard names, precise operational event times, handwritten notes, tenant secrets, certificates/keys (`*.pfx`, `*.pem`, `*.key`, `*.cer`), downloaded models, SQLite files and generated operational reports. This is enforced by `.gitignore` and by the CI **data guard** step, which fails the build if such files are tracked. Fixtures use `example.test` identities and synthetic dates only.

## Local AI
Loopback only; cloud tags and remote hosts refused; no tools; bounded and redacted input; validated output; no prompt logging; never in the intake or alert path. See OLLAMA.md.

## Desktop hardening
Context isolation, sandboxed renderer, no Node integration, a single role-checked IPC method with sender verification, a strict CSP, denied permissions, `window.open` blocked, navigation pinned, sandboxed briefing frame, and external links limited to the configured SharePoint origin.

## Demo intake server
Binds to `127.0.0.1` by default. *LAN preview* is a deliberate development option, demo environment only, synthetic data. It is not reachable from the DSV environment.

## Repository
Private. Do not publish source, enable public issues or artifacts, or push to an unapproved remote. CI artifacts are retained for a short time and contain only packaged binaries and checksums.
