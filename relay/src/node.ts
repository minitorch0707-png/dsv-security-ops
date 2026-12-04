/** Node host for the relay: local testing and self-hosting on any always-on computer. Storage: SQLite file. */
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { handle, type RelayConfig, type RelayStore, type StoredSub } from './core';

export function sqliteStore(file: string): RelayStore {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS submissions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, received_at TEXT NOT NULL, answers TEXT NOT NULL, ip_hash TEXT NOT NULL, user_agent TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ix_ip ON submissions(ip_hash, received_at);');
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
  };
}

export function startRelay(opts: { port?: number; host?: string; dbFile: string; cfg: RelayConfig }): Promise<{ url: string; close(): Promise<void> }> {
  const store = sqliteStore(opts.dbFile);
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > 64 * 1024) { res.writeHead(413); return res.end(); } chunks.push(c as Buffer); }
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
  startRelay({ port: Number(process.env.PORT ?? 8787), host: process.env.HOST ?? '127.0.0.1', dbFile: process.env.RELAY_DB ?? 'relay.sqlite', cfg: { feedToken: token } })
    .then((r) => console.log(`relay listening at ${r.url} (feed ${token.length >= 24 ? 'protected' : 'DISABLED: set FEED_TOKEN (24+ chars)'})`));
}
