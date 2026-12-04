/** Cloudflare Worker host (free plan is enough). Storage: D1. Secrets: FEED_TOKEN. */
import { handle, type RelayStore, type StoredSub } from './core';

type D1 = { prepare(q: string): { bind(...a: unknown[]): { first<T = any>(): Promise<T | null>; all<T = any>(): Promise<{ results: T[] }>; run(): Promise<{ meta: { last_row_id: number } }> } } };
export interface Env { DB: D1; FEED_TOKEN: string }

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
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const r = await handle({ method: request.method, url: request.url, header: (h) => request.headers.get(h), text: () => request.text(), ip: request.headers.get('cf-connecting-ip') ?? '' }, d1Store(env.DB), { feedToken: env.FEED_TOKEN });
    return new Response(r.body, { status: r.status, headers: r.headers });
  },
};
