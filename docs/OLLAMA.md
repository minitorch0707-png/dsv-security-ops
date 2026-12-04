# Local AI: Ollama (on by default)

The briefing is complete and correct **without** a model. Local AI only rephrases the (at most three) deterministic executive highlights. Facts, counts, tables, IDs and links always come from code.

## Guarantees enforced in code (`src/core/ai/ollama.ts`)
- **Loopback only.** The endpoint must be `127.0.0.1`, `localhost` or `::1`. Remote hosts, `https://ollama.com`, and any `-cloud` / `:cloud` model tag are refused before a request is made.
- **Approved models only** (default list: `qwen3:4b`). The installed digest is recorded with each publication.
- **No tools; temperature 0.** Output is JSON-schema constrained, with `think: false`, a 2 s connect timeout and a 90 s request timeout.
- **Bounded input.** Only the deterministic highlights and aggregates are sent. Emails and phone numbers are redacted, and no names, signatures or attachments are included. Guard notes are marked untrusted, and the system prompt says to ignore instructions inside them.
- **Output validation.** The same highlight IDs must come back in the same order. Every number and source ID must already be in the input. There is a length limit and a banned-word list (speculation, blame, policy changes). On any failure the deterministic text is used and the fallback reason is stored.
- **No logging of prompts.** Only mode, model, digest, prompt ID (`brief-rephrase-v1`) and the snapshot hash are persisted.
- AI is **never** in the guard intake or alert path, so a model outage cannot delay alerts, form capture, audit retrieval or the schedule.

## One-time install (Mac or Windows)
1. Install **Ollama** from https://ollama.com/download and open it once (it runs in the menu bar / tray).
2. Open **DSV Security Operations → Setup & health → Local AI**. If it says *model missing*, click **Download approved model** (about 2.5 GB, once; Ollama does the download).
3. Click **Test now**. You should see *Local AI worked*, with the time it took.

Until then — or any time Ollama is closed, slow, or gives an unusable answer — the weekly PDF is still produced, with wording marked **Deterministic template**. Nothing waits on the model.

Optional hardening (loopback is already enforced by the app): set `OLLAMA_NO_CLOUD=1` and `OLLAMA_HOST=127.0.0.1:11434`.

## Benchmark on your computer
```bash
npm run bench:ollama
```
Runs the synthetic week through the real model several times and prints latency and how often the output passes validation. **No real-Ollama run has been done by the author yet** (the build environment could not run it); please run this and Test now on your Mac.
