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
# edit RELAY_LABEL in wrangler.toml (shown in the app next to the connected form)
npx wrangler deploy                            # prints https://dsv-shift-form.<you>.workers.dev
cd .. && npm run relay:pair-code -- --minutes 60 --label "Manager PC"   # single-use code, printed only to you
```

Then in the desktop app: Setup → **Connect the guard form** → paste the Worker URL and the pairing code → **Pair this computer**.
The app generates its own key, stores it in the operating system's encrypted storage, and sends the relay
only its SHA-256; the code stops working once used (or when it expires; max 24 h). Failed pairing attempts
are rate-limited per IP. Revoke every paired computer with `npm run relay:pair-code -- --revoke-all`, then re-pair.

*Optional legacy:* a master `FEED_TOKEN` secret (`npx wrangler secret put FEED_TOKEN`) is still accepted
by the feed and can be entered under "Use a feed key instead".

## Briefing emails (optional, off until you set it up)

The desktop app can email each briefing (Setup → "Email the briefing"). The email is sent by this form
service, never from a personal mailbox, and the app never holds the email password. Sending needs:

1. A domain you control (for example `dsv-security-briefings.com`, about $10/year). Every email provider
   requires one: a `workers.dev` address cannot send email.
2. A free [Resend](https://resend.com) account with that domain verified (Resend shows the DNS records to add).
3. Three Worker secrets (none of them go in git):

```bash
npx wrangler secret put RESEND_API_KEY --config wrangler.pilot.toml
npx wrangler secret put MAIL_FROM --config wrangler.pilot.toml        # e.g. DSV Security Operations <briefings@your-domain>
npx wrangler secret put MAIL_ALLOWED_TO --config wrangler.pilot.toml  # comma-separated; only these addresses can ever receive mail
```

Then in the app: Setup → "Email the briefing" → enter the recipient → choose when → **Turn email on**.
Until all of this is done the app sends nothing; the form service answers `mail_not_configured`.

## Self-hosting without Cloudflare

`npm run relay:node` runs the same handler on Node (SQLite file). Environment: `FEED_TOKEN`, `PORT`, `HOST`, `RELAY_DB`.
It must be reachable over HTTPS from phones (put it behind your own TLS proxy) — the app refuses plain http except localhost.

## Tests

`npm test` runs `test/relay.test.ts` (privacy, validation, idempotency, rate limit, paging) and
`test/relay-sync.test.ts` (relay → app sync → automatic briefings → final weekly → wrong-key failure).
