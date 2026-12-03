import { tx, type DB } from './db';

type Row = Record<string, any>;

export function getKv(db: DB, table: 'settings' | 'worker_state', key: string): string | null {
  const r = db.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key) as Row | undefined;
  return r ? String(r.value) : null;
}
export function setKv(db: DB, table: 'settings' | 'worker_state', key: string, value: string, at = new Date().toISOString()) {
  db.prepare(`INSERT INTO ${table} (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, at);
}
export function getJson<T>(db: DB, table: 'settings' | 'worker_state', key: string, fallback: T): T {
  const v = getKv(db, table, key);
  if (v === null) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}
export const setJson = (db: DB, table: 'settings' | 'worker_state', key: string, v: unknown, at?: string) => setKv(db, table, key, JSON.stringify(v), at);

/**
 * Leases: exclusive, time-bounded ownership of a job (e.g. publish:BRA:weekly:2026-11-23).
 * The same API is implemented over SharePoint (ETag/If-Match) when two hosts share a site —
 * see src/adapters/graph/sharepoint-lease.ts. "Run now" in the desktop uses the same lease,
 * so it can never race the scheduled run.
 */
export interface LeaseStore {
  acquire(name: string, holder: string, ttlSeconds: number, nowUtc: string): boolean;
  release(name: string, holder: string): void;
}

export class SqliteLeaseStore implements LeaseStore {
  constructor(private db: DB) {}
  acquire(name: string, holder: string, ttlSeconds: number, nowUtc: string): boolean {
    return tx(this.db, () => {
      const r = this.db.prepare('SELECT * FROM leases WHERE name = ?').get(name) as Row | undefined;
      if (r && r.holder !== holder && r.expires_at_utc > nowUtc) return false;
      const exp = new Date(Date.parse(nowUtc) + ttlSeconds * 1000).toISOString();
      this.db.prepare('INSERT INTO leases (name, holder, expires_at_utc, acquired_at_utc) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET holder = excluded.holder, expires_at_utc = excluded.expires_at_utc, acquired_at_utc = excluded.acquired_at_utc').run(name, holder, exp, nowUtc);
      return true;
    });
  }
  release(name: string, holder: string) {
    this.db.prepare('DELETE FROM leases WHERE name = ? AND holder = ?').run(name, holder);
  }
}

export type SyncState = { source: string; lastAttemptUtc: string | null; lastSuccessUtc: string | null; watermark: string | null; lastError: string | null; consecutiveFailures: number };
export const defaultSync = (source: string): SyncState => ({ source, lastAttemptUtc: null, lastSuccessUtc: null, watermark: null, lastError: null, consecutiveFailures: 0 });
export const getSync = (db: DB, source = 'unconfigured') => getJson<SyncState>(db, 'worker_state', 'sync', defaultSync(source));
export const setSync = (db: DB, s: SyncState) => setJson(db, 'worker_state', 'sync', s);

export type Heartbeat = { host: string; environment: string; atUtc: string; lastRun: { job: string; startedUtc: string; finishedUtc: string | null; ok: boolean; message: string } | null; nextScheduledUtc: string | null; recovery: string; version: string };
export const getHeartbeat = (db: DB) => getJson<Heartbeat | null>(db, 'worker_state', 'heartbeat', null);
export const setHeartbeat = (db: DB, h: Heartbeat) => setJson(db, 'worker_state', 'heartbeat', h, h.atUtc);
