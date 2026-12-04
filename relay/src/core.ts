/**
 * Relay core: pure request handler used by the Cloudflare Worker and the Node server.
 *   PUBLIC  (QR target):  GET /f (form), GET /form.js|css, GET /schema.json, POST /api/submit, GET /api/health
 *   PRIVATE (needs the feed token):  GET /api/feed?after=<seq>, POST /api/mail (only to allow-listed recipients; each email once),
 *                                    POST|GET /api/actions (follow-up actions shared between the paired computers)
 * The submission time is the server's receipt time; guards cannot set it.
 */
import { ALL_QUESTIONS, QUESTIONS, LEGACY_QUESTIONS, formSectionPath, sectionPath, type Question } from '../../src/core/form-schema';
import { FORM_CSS, FORM_JS, formHtml, schemaJson } from './formPage';

export type StoredSub = { id: string; receivedAt: string; answers: Record<string, string>; ipHash: string; userAgent: string };
export interface RelayStore {
  insert(s: StoredSub): Promise<{ seq: number; duplicate: boolean }>;
  since(afterSeq: number, limit: number): Promise<(StoredSub & { seq: number })[]>;
  countFromIpSince(ipHash: string, sinceIso: string): Promise<number>;
  /** Consumes a single-use pairing code and registers the hash of a desktop app's own feed key. */
  pair(codeHash: string, keyHash: string, label: string, nowIso: string): Promise<'ok' | 'invalid' | 'used' | 'expired'>;
  keyValid(keyHash: string): Promise<boolean>;
  countPairFailuresSince(ipHash: string, sinceIso: string): Promise<number>;
  notePairFailure(ipHash: string, nowIso: string): Promise<void>;
  /** Follow-up actions shared between paired apps (append-only). */
  addAction(id: string, at: string, body: string): Promise<{ seq: number; duplicate: boolean }>;
  actionsSince(afterSeq: number, limit: number): Promise<{ seq: number; id: string; at: string; body: string }[]>;
  /** Claims an email key; false if that email was already sent (or is being sent). */
  claimMail(key: string, at: string): Promise<boolean>;
  releaseMail(key: string): Promise<void>;
}
/** feedToken: optional break-glass key (Worker secret). relayLabel: shown in the app, e.g. "PILOT — owner's test account" or "DSV Brampton — manager-owned". */
export type MailMessage = { to: string[]; subject: string; html: string; text: string; attachments: { filename: string; contentBase64: string }[]; idempotencyKey: string };
/** Outgoing mail (optional). The provider key stays on the relay; the desktop app never holds it. Recipients must be on allowedTo. */
export type MailConfig = { from: string; allowedTo: string[]; send(m: MailMessage & { from: string }): Promise<{ id: string }> };
export type RelayConfig = { feedToken?: string; relayLabel?: string; now?: () => Date; maxPerIpPer10Min?: number; mail?: MailConfig | null };
/** Pairing codes: 10 Crockford base32 characters (shown as XXXXX-XXXXX), single use, short expiry. */
export const normalizePairCode = (c: string) => c.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
export type RelayRequest = { method: string; url: string; header(name: string): string | null; text(): Promise<string>; ip: string };
export type RelayResponse = { status: number; headers: Record<string, string>; body: string };

const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
const json = (status: number, v: unknown, extra: Record<string, string> = {}): RelayResponse => ({ status, headers: { ...SEC, 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }, body: JSON.stringify(v) });
const MAX_BODY = 32 * 1024;
const MAX_TEXT = 4000;
const MAX_MAIL = 6 * 1024 * 1024;

export function safeEqual(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const visible = (q: Question, a: Record<string, string>) => !q.showIf || q.showIf.in.includes(a[q.showIf.key]);

/** Server-side validation against the shared schema. Returns an error message or null. */
export function validateAnswers(a: Record<string, string>): string | null {
  const byKey = new Map(ALL_QUESTIONS.map((q) => [q.key, q]));
  for (const [k, v] of Object.entries(a)) {
    const q = byKey.get(k);
    if (!q) return `Unknown field ${k.slice(0, 40)}`;
    if (typeof v !== 'string' || v.length > MAX_TEXT) return `Invalid value for ${k}`;
    if (q.type === 'multi_choice') {
      let arr: unknown; try { arr = JSON.parse(v); } catch { return `Invalid value for ${k}`; }
      if (!Array.isArray(arr) || arr.some((x) => typeof x !== 'string' || !q.choices!.some((c) => c.code === x))) return `Invalid choice for ${k}`;
    } else if ((q.type === 'choice' || q.type === 'attest') && !q.choices!.some((c) => c.code === v)) return `Invalid choice for ${k}`;
    else if (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return `Invalid date for ${k}`;
  }
  // Pages loaded before an update may still send the older 1.1 layout for a few minutes; accept both.
  const legacy = 'has_issue' in a;
  const path = legacy ? sectionPath(a.submission_type as never, a.has_issue) : formSectionPath(a.submission_type, a);
  for (const q of legacy ? [...QUESTIONS.filter((x) => x.section === 'A' || x.section === 'D' || x.section === 'E' || x.section === 'Z' || x.key.startsWith('check.')), ...LEGACY_QUESTIONS] : QUESTIONS) {
    if (!q.required || !path.includes(q.section) || !visible(q, a)) continue;
    if (!(a[q.key] ?? '').trim() || (q.type === 'multi_choice' && a[q.key] === '[]')) return `Missing required answer: ${q.title}`;
  }
  return null;
}

export async function handle(req: RelayRequest, store: RelayStore, cfg: RelayConfig): Promise<RelayResponse> {
  const now = (cfg.now ?? (() => new Date()))();
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/f')) return { status: 200, headers: { ...SEC, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'" }, body: formHtml() };
    if (req.method === 'GET' && p === '/form.js') return { status: 200, headers: { ...SEC, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' }, body: FORM_JS };
    if (req.method === 'GET' && p === '/form.css') return { status: 200, headers: { ...SEC, 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300' }, body: FORM_CSS };
    if (req.method === 'GET' && p === '/schema.json') return { status: 200, headers: { ...SEC, 'content-type': 'application/json', 'cache-control': 'public, max-age=300' }, body: schemaJson() };
    if (req.method === 'GET' && p === '/api/health') return json(200, { ok: true, service: 'dsv-shift-relay', label: cfg.relayLabel ?? null });

    if (req.method === 'POST' && p === '/api/pair') {
      if (!(req.header('content-type') ?? '').startsWith('application/json')) return json(415, { error: 'JSON only' });
      const raw = await req.text();
      if (raw.length > 2048) return json(413, { error: 'too large' });
      let j: { code?: string; keyHash?: string; label?: string };
      try { j = JSON.parse(raw); } catch { return json(400, { error: 'bad request' }); }
      const ipHash = await sha256Hex(`${req.ip}|dsv-relay-pair`);
      if ((await store.countPairFailuresSince(ipHash, new Date(now.getTime() - 60 * 60_000).toISOString())) >= 10) return json(429, { error: 'too many wrong pairing codes from this network; wait an hour' });
      const code = normalizePairCode(String(j.code ?? ''));
      if (code.length !== 10 || !/^[0-9a-f]{64}$/.test(String(j.keyHash ?? ''))) { await store.notePairFailure(ipHash, now.toISOString()); return json(400, { error: 'That pairing code is not valid.' }); }
      const r = await store.pair(await sha256Hex(`pair|${code}`), String(j.keyHash), String(j.label ?? 'desktop').slice(0, 60), now.toISOString());
      if (r !== 'ok') { await store.notePairFailure(ipHash, now.toISOString()); return json(r === 'used' ? 409 : 400, { error: r === 'used' ? 'That pairing code was already used. Ask for a new one.' : r === 'expired' ? 'That pairing code has expired. Ask for a new one.' : 'That pairing code is not valid.' }); }
      return json(200, { ok: true, label: cfg.relayLabel ?? null });
    }

    if (req.method === 'POST' && p === '/api/submit') {
      if (!(req.header('content-type') ?? '').startsWith('application/json')) return json(415, { error: 'JSON only' });
      const origin = req.header('origin');
      if (origin && new URL(origin).host !== url.host) return json(403, { error: 'cross-origin submissions are not accepted' });
      const raw = await req.text();
      if (raw.length > MAX_BODY) return json(413, { error: 'too large' });
      let j: { submissionId?: string; website?: string; answers?: Record<string, string> };
      try { j = JSON.parse(raw); } catch { return json(400, { error: 'bad request' }); }
      if (!j.submissionId || !/^[0-9a-f-]{36}$/i.test(j.submissionId) || !j.answers || typeof j.answers !== 'object' || Array.isArray(j.answers)) return json(400, { error: 'bad request' });
      if (j.website) return json(200, { ok: true, reference: 'R-0' }); // honeypot: pretend success, store nothing
      const err = validateAnswers(j.answers);
      if (err) return json(422, { error: err });
      const ipHash = await sha256Hex(`${req.ip}|dsv-relay`);
      const limit = cfg.maxPerIpPer10Min ?? 40;
      if ((await store.countFromIpSince(ipHash, new Date(now.getTime() - 10 * 60_000).toISOString())) >= limit) return json(429, { error: 'too many submissions from this network; wait a few minutes' }, { 'retry-after': '300' });
      const r = await store.insert({ id: j.submissionId.toLowerCase(), receivedAt: now.toISOString(), answers: j.answers, ipHash, userAgent: (req.header('user-agent') ?? '').slice(0, 160) });
      return json(200, { ok: true, duplicate: r.duplicate, reference: `R-${r.seq}` });
    }

    const authorized = async () => {
      const auth = req.header('authorization') ?? '';
      const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const master = !!cfg.feedToken && cfg.feedToken.length >= 24 && safeEqual(tok, cfg.feedToken);
      return master || (tok.length >= 24 && (await store.keyValid(await sha256Hex(tok))));
    };

    if (req.method === 'POST' && p === '/api/mail') {
      if (!(await authorized())) return json(401, { error: 'invalid feed token' }, { 'www-authenticate': 'Bearer' });
      if (!cfg.mail) return json(503, { error: 'mail_not_configured', detail: 'Email sending is not set up on the form service yet.' });
      const raw = await req.text();
      if (raw.length > MAX_MAIL) return json(413, { error: 'too large' });
      let m: Partial<MailMessage>;
      try { m = JSON.parse(raw); } catch { return json(400, { error: 'bad request' }); }
      const allowed = new Set(cfg.mail.allowedTo.map((x) => x.trim().toLowerCase()).filter(Boolean));
      const to = Array.isArray(m.to) ? m.to.map((x) => String(x).trim().toLowerCase()) : [];
      if (!to.length || to.length > 10) return json(400, { error: 'bad recipients' });
      const blocked = to.filter((x) => !allowed.has(x));
      if (blocked.length) return json(403, { error: 'recipient_not_allowed', detail: `Not on the form service's allowed list: ${blocked.join(', ')}` });
      if (typeof m.subject !== 'string' || !m.subject || m.subject.length > 200 || typeof m.html !== 'string' || typeof m.text !== 'string' || typeof m.idempotencyKey !== 'string') return json(400, { error: 'bad request' });
      const attachments = (Array.isArray(m.attachments) ? m.attachments : []).slice(0, 3).map((a) => ({ filename: String(a.filename).replace(/[^\w .()-]/g, '_').slice(0, 100), contentBase64: String(a.contentBase64) }));
      const key = m.idempotencyKey.slice(0, 200);
      // Two paired computers queue the same emails; only the first one is sent.
      if (!(await store.claimMail(key, now.toISOString()))) return json(200, { ok: true, duplicate: true });
      try {
        const r = await cfg.mail.send({ from: cfg.mail.from, to, subject: m.subject, html: m.html, text: m.text, attachments, idempotencyKey: key });
        return json(200, { ok: true, id: r.id });
      } catch (e) { await store.releaseMail(key); throw e; }
    }

    if (p === '/api/actions' && (req.method === 'POST' || req.method === 'GET')) {
      if (!(await authorized())) return json(401, { error: 'invalid feed token' }, { 'www-authenticate': 'Bearer' });
      if (req.method === 'GET') {
        const after = Math.max(0, Number(url.searchParams.get('after') ?? 0) || 0);
        const rows = await store.actionsSince(after, 500);
        return json(200, { items: rows.map((r) => ({ seq: r.seq, id: r.id, at: r.at, action: JSON.parse(r.body) })), nextAfter: rows.length ? rows[rows.length - 1].seq : after, more: rows.length === 500 });
      }
      const raw = await req.text();
      if (raw.length > 16 * 1024) return json(413, { error: 'too large' });
      let j: { id?: string; action?: unknown };
      try { j = JSON.parse(raw); } catch { return json(400, { error: 'bad request' }); }
      if (!j.id || !/^[0-9a-f-]{36}$/i.test(j.id) || !j.action || typeof j.action !== 'object') return json(400, { error: 'bad request' });
      const r = await store.addAction(j.id.toLowerCase(), now.toISOString(), JSON.stringify(j.action));
      return json(200, { ok: true, seq: r.seq, duplicate: r.duplicate });
    }

    if (req.method === 'GET' && p === '/api/feed') {
      if (!(await authorized())) return json(401, { error: 'invalid feed token' }, { 'www-authenticate': 'Bearer' });
      const after = Math.max(0, Number(url.searchParams.get('after') ?? 0) || 0);
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 200) || 200));
      const rows = await store.since(after, limit);
      return json(200, { service: 'dsv-shift-relay', label: cfg.relayLabel ?? null, serverTime: now.toISOString(), items: rows.map((r) => ({ seq: r.seq, id: r.id, receivedAt: r.receivedAt, answers: r.answers, userAgent: r.userAgent })), nextAfter: rows.length ? rows[rows.length - 1].seq : after, more: rows.length === limit });
    }
    return { status: 404, headers: SEC, body: 'Not found' };
  } catch (e) {
    if (p === '/api/mail') return json(502, { error: 'mail_send_failed', detail: String((e as Error).message ?? e).slice(0, 300) });
    return json(500, { error: 'server error' });
  }
}
