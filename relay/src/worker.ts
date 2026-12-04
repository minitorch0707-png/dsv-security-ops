/** Cloudflare Worker host (free plan is enough). Storage: D1. Desktop apps pair with single-use codes; FEED_TOKEN secret is an optional break-glass key. */
import { handle, type MailConfig, type RelayStore, type StoredSub } from './core';

type D1 = { prepare(q: string): { bind(...a: unknown[]): { first<T = any>(): Promise<T | null>; all<T = any>(): Promise<{ results: T[] }>; run(): Promise<{ meta: { last_row_id: number } }> } } };
export interface Env { DB: D1; FEED_TOKEN?: string; RELAY_LABEL?: string; RESEND_API_KEY?: string; MAIL_FROM?: string; MAIL_ALLOWED_TO?: string }

/** Briefing emails go out through Resend (resend.com) when RESEND_API_KEY, MAIL_FROM and MAIL_ALLOWED_TO are set as Worker secrets. */
function resendMail(env: Env): MailConfig | null {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !env.MAIL_ALLOWED_TO) return null;
  return {
    from: env.MAIL_FROM,
    allowedTo: env.MAIL_ALLOWED_TO.split(','),
    async send(m) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': m.idempotencyKey },
        body: JSON.stringify({ from: m.from, to: m.to, subject: m.subject, html: m.html, text: m.text, attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.contentBase64 })) }),
      });
      const j = (await r.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!r.ok) throw new Error(`email provider ${r.status}: ${j.message ?? 'error'}`);
      return { id: j.id ?? '' };
    },
  };
}

const d1Store = (db: D1): RelayStore => ({
  async insert(s: StoredSub) {
    const ex = await db.prepare('SELECT seq FROM submissions WHERE id = ?').bind(s.id).first<{ seq: number }>();
    if (ex) return { seq: ex.seq, duplicate: true };
    try {
      const r = await db.prepare('INSERT INTO submissions (id, received_at, answers, ip_hash, user_agent) VALUES (?,?,?,?,?)').bind(s.id, s.receivedAt, JSON.stringify(s.answers), s.ipHash, s.userAgent).run();
      return { seq: r.meta.last_row_id, duplicate: false };
    } catch {
      const again = await db.prepare('SELECT seq FROM submissions WHERE id = ?').bind(s.id).first<{ seq: number }>();
      if (again) return { seq: again.seq, duplicate: true };
      throw new Error('insert failed');
    }
  },
  async since(after, limit) {
    const r = await db.prepare('SELECT seq, id, received_at, answers, ip_hash, user_agent FROM submissions WHERE seq > ? ORDER BY seq LIMIT ?').bind(after, limit).all<any>();
    return r.results.map((x) => ({ seq: x.seq, id: x.id, receivedAt: x.received_at, answers: JSON.parse(x.answers), ipHash: x.ip_hash, userAgent: x.user_agent }));
  },
  async countFromIpSince(ipHash, sinceIso) { return Number((await db.prepare('SELECT COUNT(*) c FROM submissions WHERE ip_hash = ? AND received_at >= ?').bind(ipHash, sinceIso).first<{ c: number }>())?.c ?? 0); },

  async pair(codeHash, keyHash, label, nowIso) {
    const c = await db.prepare('SELECT expires_at, used_at FROM pair_codes WHERE code_hash = ?').bind(codeHash).first<{ expires_at: string; used_at: string | null }>();
    if (!c) return 'invalid';
    if (c.used_at) return 'used';
    if (c.expires_at < nowIso) return 'expired';
    const u = await db.prepare('UPDATE pair_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL').bind(nowIso, codeHash).run() as any;
    if ((u.meta?.changes ?? 1) === 0) return 'used';
    await db.prepare('INSERT OR IGNORE INTO app_keys (key_hash, label, created_at) VALUES (?,?,?)').bind(keyHash, label, nowIso).run();
    return 'ok';
  },
  async keyValid(keyHash) { return !!(await db.prepare('SELECT 1 x FROM app_keys WHERE key_hash = ? AND revoked = 0').bind(keyHash).first()); },
  async countPairFailuresSince(ipHash, sinceIso) { return Number((await db.prepare('SELECT COUNT(*) c FROM pair_failures WHERE ip_hash = ? AND at >= ?').bind(ipHash, sinceIso).first<{ c: number }>())?.c ?? 0); },
  async notePairFailure(ipHash, nowIso) { await db.prepare('INSERT INTO pair_failures (ip_hash, at) VALUES (?,?)').bind(ipHash, nowIso).run(); },
  async addAction(id, at, body) {
    const ex = await db.prepare('SELECT seq FROM actions WHERE id = ?').bind(id).first<{ seq: number }>();
    if (ex) return { seq: ex.seq, duplicate: true };
    const r = await db.prepare('INSERT INTO actions (id, at, body) VALUES (?,?,?)').bind(id, at, body).run();
    return { seq: r.meta.last_row_id, duplicate: false };
  },
  async actionsSince(after, limit) { return (await db.prepare('SELECT seq, id, at, body FROM actions WHERE seq > ? ORDER BY seq LIMIT ?').bind(after, limit).all<any>()).results; },
  async claimMail(key, at) { const r = (await db.prepare('INSERT OR IGNORE INTO mail_sent (key, at) VALUES (?,?)').bind(key, at).run()) as any; return (r.meta?.changes ?? 0) > 0; },
  async releaseMail(key) { await db.prepare('DELETE FROM mail_sent WHERE key = ?').bind(key).run(); },
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const r = await handle({ method: request.method, url: request.url, header: (h) => request.headers.get(h), text: () => request.text(), ip: request.headers.get('cf-connecting-ip') ?? '' }, d1Store(env.DB), { feedToken: env.FEED_TOKEN, relayLabel: env.RELAY_LABEL, mail: resendMail(env) });
    return new Response(r.body, { status: r.status, headers: r.headers });
  },
};
