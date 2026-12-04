# Hosted form + private feed (owner-run relay)

A tiny Cloudflare Worker + D1 database. It does two things and nothing else:

| Route | Who can use it | What it does |
|---|---|---|
| `GET /f` (also `/`) | anyone with the QR / link | the phone checklist (the existing 11 checks, shift, issue and follow-up fields) |
| `POST /api/submit` | the public form | validates, de-duplicates, stores with a **server-stamped** receipt time |
| `GET /api/feed?after=N` | **only** the desktop app (Bearer feed key) | pages of stored submissions in order |

There is no listing page and no read access without the feed key; the response archive is private.
Guards: server-side validation against the same schema as the app, 32 KB body cap, same-origin only,
hidden honeypot field, per-IP (hashed) rate limit, retries are idempotent.

Needs only a free Cloudflare account — no DSV IT, no Microsoft tenant.

## One-time setup (≈10 minutes)

```bash
cd relay
npx wrangler login
npx wrangler d1 create dsv-shift-form          # copy the printed database_id into wrangler.toml
npx wrangler d1 execute dsv-shift-form --remote --file schema.sql
openssl rand -hex 32                           # this is the FEED KEY — keep it private
npx wrangler secret put FEED_TOKEN             # paste the key when asked
npx wrangler deploy                            # prints https://dsv-shift-form.<you>.workers.dev
```

Then in the desktop app: Setup → Hosted form → paste the Worker URL and the feed key → **Test connection**.
The QR for `<worker-url>/f` appears immediately (Open form / Copy link / Print QR).
The feed key is stored in the operating system's encrypted storage and is never written to the repo,
the config, or the database. To rotate it: `wrangler secret put FEED_TOKEN` again, then paste the new key in the app.

## Self-hosting without Cloudflare

`npm run relay:node` runs the same handler on Node (SQLite file). Environment: `FEED_TOKEN`, `PORT`, `HOST`, `RELAY_DB`.
It must be reachable over HTTPS from phones (put it behind your own TLS proxy) — the app refuses plain http except localhost.

## Tests

`npm test` runs `test/relay.test.ts` (privacy, validation, idempotency, rate limit, paging) and
`test/relay-sync.test.ts` (relay → app sync → automatic briefings → final weekly → wrong-key failure).
