# DSV Security Operations (standalone)

A desktop app (Mac and Windows) for the DSV Road, Brampton security team. Guards scan a QR code and fill in a **Microsoft Form**; the manager downloads the responses from Forms, clicks **Import Forms Responses**, and creates a **one-page weekly PDF briefing** (local Ollama writes the wording; facts, counts and links are computed deterministically).

No Microsoft sign-in, SharePoint, Power Automate or worker service. Data stays on the computer.

- Guide for the manager: [docs/QUICK_GUIDE.md](docs/QUICK_GUIDE.md)
- Build the Microsoft Form: [docs/FORM_SETUP.md](docs/FORM_SETUP.md)
- Local AI: [docs/OLLAMA.md](docs/OLLAMA.md) · Security: [docs/SECURITY.md](docs/SECURITY.md)
- Verification status (what is and is not proven): [docs/STATUS.md](docs/STATUS.md)

## Develop
```bash
npm ci
npm test            # unit tests
npm start           # builds and opens the app (live archive, starts empty)
npm run dist:mac    # on a Mac: builds the .dmg and .zip in release/
npm run dist:win    # on Windows: builds the installer and portable .exe in release/
npm run sample:forms   # writes samples/forms-export-SAMPLE.xlsx (a labelled sample, not a real Forms export)
npm run bench:ollama   # real-model benchmark (needs Ollama + qwen3:4b)
```
`npm start -- --env=demo` opens a separate synthetic demo database for developers only.
