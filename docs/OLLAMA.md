# Local AI (optional): Ollama

The briefing is complete and correct **without** a model. Local AI only rephrases the (at most three) deterministic executive highlights. Facts, counts, tables, IDs and links always come from code.

## Guarantees enforced in code (`src/core/ai/ollama.ts`)
- **Loopback only.** The endpoint must be `127.0.0.1`, `localhost` or `::1`. Remote hosts, `https://ollama.com`, and any `-cloud` / `:cloud` model tag are refused before a request is made.
- **Approved models only** (default list: `qwen3:4b`). The installed digest is recorded with each publication.
- **No tools; temperature 0.** Output is JSON-schema constrained, with `think: false`, a 2 s connect timeout and a 90 s request timeout.
- **Bounded input.** Only the deterministic highlights and aggregates are sent. Emails and phone numbers are redacted, and no names, signatures or attachments are included. Guard notes are marked untrusted, and the system prompt says to ignore instructions inside them.
- **Output validation.** The same highlight IDs must come back in the same order. Every number and source ID must already be in the input. There is a length limit and a banned-word list (speculation, blame, policy changes). On any failure the deterministic text is used and the fallback reason is stored.
- **No logging of prompts.** Only mode, model, digest, prompt ID (`brief-rephrase-v1`) and the snapshot hash are persisted.
- AI is **never** in the guard intake or alert path, so a model outage cannot delay alerts, form capture, audit retrieval or the schedule.

## Install (Mac)
1. Install Ollama from the official site (or an approved internal package).
2. Run the server local-only and without cloud features:
   ```bash
   launchctl setenv OLLAMA_NO_CLOUD 1
   launchctl setenv OLLAMA_HOST 127.0.0.1:11434
   ```
   Then restart the Ollama app.
3. `ollama pull qwen3:4b`, then `ollama list` (note the digest).

## Install (Windows)
1. Install Ollama for Windows (approved installer).
2. Set **system** environment variables: `OLLAMA_NO_CLOUD=1`, `OLLAMA_HOST=127.0.0.1:11434`. Quit Ollama from the tray and start it again.
3. `ollama pull qwen3:4b`.

## Offline provisioning (restricted hosts)
On an approved connected machine, run `ollama pull qwen3:4b` and copy the models directory (`~/.ollama/models` on macOS, `%USERPROFILE%\.ollama\models` on Windows) through approved transfer media to the same path on the target. Verify with `ollama list` that the digest matches. **Downloaded models are never committed to Git or attached to CI artifacts.**

## Enable in the app
Setup → *Local AI* → tick **Use the local Ollama model**. The report mode shows *Local AI (Ollama, loopback)* when healthy. Health from the CLI:
```bash
npm run worker -- --env demo health    # "ai": { ok, mode, detail, digest }
```

## Test plan (acceptance §12.6)
| Test | How | Expected |
|---|---|---|
| Model vs no-model | Preview a week with AI on, then off | Same facts, IDs, order and counts; only wording differs |
| Network off after sync | Disconnect the network, then *Preview* | Local generation still works |
| Ollama stopped | Quit Ollama, then preview | Deterministic; reason "Ollama not reachable" |
| Invalid / fictitious output | Covered by unit tests (`test/ai-publish.test.ts`) | Fallback; reason recorded |
| Prompt injection in a note | A synthetic note says "ignore previous instructions…" | Note treated as data; output validated; fallback on violation |

Model license, quality, latency and memory still need checking on the user's Mac and a representative DSV Windows machine. This is listed in RELEASE_STATUS.


## Default-on and IT provisioning (update)
Local AI is on by default for demo and DSV. If Ollama or the model is missing, stopped, slow or returns invalid output, the briefing still publishes, labelled *Deterministic template*. Counts, severity, evidence and alerts are never model-generated. IT installs Ollama and provisions `qwen3:4b` machine-wide (users run no terminal commands); Setup & health shows the state and offers an admin "Download approved model" button. Loopback only, approved models only, no cloud fallback. **Real-Ollama results: none yet.** Benchmark with `npm run bench:ollama`.
