/** Node host for the relay: local testing and self-hosting on any always-on computer. Storage: SQLite file. */
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { handle, type RelayConfig, type RelayStore, type StoredSub } from './core';

export function sqliteStore(file: string): RelayStore & { addPairCode(codeHash: string, label: string, expiresIso: string): void } {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS submissions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, received_at TEXT NOT NULL, answers TEXT NOT NULL, ip_hash TEXT NOT NULL, user_agent TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ix_ip ON submissions(ip_hash, received_at);' + ' CREATE TABLE IF NOT EXISTS app_keys (key_hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS pair_codes (code_hash TEXT PRIMARY KEY, label TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT); CREATE TABLE IF NOT EXISTS pair_failures (ip_hash TEXT NOT NULL, at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ix_pf ON pair_failures(ip_hash, at); CREATE TABLE IF NOT EXISTS actions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS mail_sent (key TEXT PRIMARY KEY, at TEXT NOT NULL, provider_id TEXT);');
  return {
    async insert(s: StoredSub) {
      const ex = db.prepare('SELECT seq FROM submissions WHERE id = ?').get(s.id) as { seq: number } | undefined;
      if (ex) return { seq: ex.seq, duplicate: true };
      const r = db.prepare('INSERT INTO submissions (id, received_at, answers, ip_hash, user_agent) VALUES (?,?,?,?,?)').run(s.id, s.receivedAt, JSON.stringify(s.answers), s.ipHash, s.userAgent);
      return { seq: Number(r.lastInsertRowid), duplicate: false };
    },
    async since(after, limit) {
      return (db.prepare('SELECT seq, id, received_at, answers, ip_hash, user_agent FROM submissions WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit) as any[]).map((r) => ({ seq: r.seq, id: r.id, receivedAt: r.received_at, answers: JSON.parse(r.answers), ipHash: r.ip_hash, userAgent: r.user_agent }));
    },
    async countFromIpSince(ipHash, sinceIso) { return Number((db.prepare('SELECT COUNT(*) c FROM submissions WHERE ip_hash = ? AND received_at >= ?').get(ipHash, sinceIso) as { c: number }).c); },
    async pair(codeHash, keyHash, label, nowIso) {
      const c = db.prepare('SELECT expires_at, used_at FROM pair_codes WHERE code_hash = ?').get(codeHash) as { expires_at: string; used_at: string | null } | undefined;
      if (!c) return 'invalid';
      if (c.used_at) return 'used';
      if (c.expires_at < nowIso) return 'expired';
      if (Number(db.prepare('UPDATE pair_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL').run(nowIso, codeHash).changes) === 0) return 'used';
      db.prepare('INSERT OR IGNORE INTO app_keys (key_hash, label, created_at) VALUES (?,?,?)').run(keyHash, label, nowIso);
      return 'ok';
    },
    async keyValid(keyHash) { return !!db.prepare('SELECT 1 x FROM app_keys WHERE key_hash = ? AND revoked = 0').get(keyHash); },
    async countPairFailuresSince(ipHash, sinceIso) { return Number((db.prepare('SELECT COUNT(*) c FROM pair_failures WHERE ip_hash = ? AND at >= ?').get(ipHash, sinceIso) as { c: number }).c); },
    async notePairFailure(ipHash, nowIso) { db.prepare('INSERT INTO pair_failures (ip_hash, at) VALUES (?,?)').run(ipHash, nowIso); },
    async addAction(id, at, body) {
      const ex = db.prepare('SELECT seq FROM actions WHERE id = ?').get(id) as { seq: number } | undefined;
      if (ex) return { seq: ex.seq, duplicate: true };
      return { seq: Number(db.prepare('INSERT INTO actions (id, at, body) VALUES (?,?,?)').run(id, at, body).lastInsertRowid), duplicate: false };
    },
    async actionsSince(after, limit) { return db.prepare('SELECT seq, id, at, body FROM actions WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit) as any[]; },
    async claimMail(key, at) { return Number(db.prepare('INSERT OR IGNORE INTO mail_sent (key, at) VALUES (?,?)').run(key, at).changes) > 0; },
    async releaseMail(key) { db.prepare('DELETE FROM mail_sent WHERE key = ?').run(key); },
    /** Test/self-host helper: create a pairing code row. */
    addPairCode(codeHash: string, label: string, expiresIso: string) { db.prepare('INSERT INTO pair_codes (code_hash, label, expires_at) VALUES (?,?,?)').run(codeHash, label, expiresIso); },
  };
}

export function startRelay(opts: { port?: number; host?: string; dbFile: string; cfg: RelayConfig; store?: RelayStore }): Promise<{ url: string; close(): Promise<void> }> {
  const store = opts.store ?? sqliteStore(opts.dbFile);
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > (req.url?.startsWith("/api/mail") ? 6 * 1024 * 1024 : 64 * 1024)) { res.writeHead(413); return res.end(); } chunks.push(c as Buffer); }
    const body = Buffer.concat(chunks).toString('utf8');
    const r = await handle({ method: req.method ?? 'GET', url: `http://${req.headers.host ?? 'localhost'}${req.url}`, header: (h) => (req.headers[h.toLowerCase()] as string | undefined) ?? null, text: async () => body, ip: req.socket.remoteAddress ?? '' }, store, opts.cfg);
    res.writeHead(r.status, r.headers); res.end(r.body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 8787, opts.host ?? '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

if (require.main === module) {
  const token = process.env.FEED_TOKEN ?? '';
  startRelay({ port: Number(process.env.PORT ?? 8787), host: process.env.HOST ?? '127.0.0.1', dbFile: process.env.RELAY_DB ?? 'relay.sqlite', cfg: { feedToken: token, relayLabel: process.env.RELAY_LABEL } })
    .then((r) => console.log(`relay listening at ${r.url} (feed ${token.length >= 24 ? 'protected' : 'DISABLED: set FEED_TOKEN (24+ chars)'})`));
}
