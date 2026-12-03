import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { DEFAULT_AI_CONFIG } from '../src/core/ai/ollama';
import { MIGRATIONS, openDb } from '../src/store/db';
import { ingest } from '../src/store/pipeline';
import { publishPeriod } from '../src/store/publish';
import { getJson, setKv, SqliteLeaseStore } from '../src/store/state';
import { syntheticExampleWeek, EXAMPLE_WEEK } from '../fixtures/synthetic';

const cfg = DEFAULT_SITE_CONFIG;

describe('database persistence across restarts / re-migration', () => {
  it('reopening keeps settings, snapshots, outbox queue and lease state; migrations are not re-applied', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv-persist-'));
    const file = path.join(dir, 'ops.sqlite');
    let db = openDb(file);
    setKv(db, 'settings', 'app_config', JSON.stringify({ intake: { formUrl: 'https://forms.office.com/r/EXAMPLE' } }));
    for (const e of syntheticExampleWeek(cfg).envelopes) ingest(db, cfg, e);
    const leases = new SqliteLeaseStore(db);
    const pub = await publishPeriod(db, cfg, { cadence: 'weekly', periodStart: EXAMPLE_WEEK, environment: 'demo', trigger: 'scheduled', actor: 't', ai: DEFAULT_AI_CONFIG, leases, holder: 'h1', now: () => '2026-11-30T19:00:00.000Z' });
    expect(pub.status).toBe('published');
    expect(leases.acquire('hold:test', 'h1', 3600, '2026-11-30T19:00:00.000Z')).toBe(true);
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    const before = { pubs: count('publications'), outbox: count('notification_outbox'), reports: count('shift_reports'), migr: count('schema_migrations') };
    expect(before.outbox).toBeGreaterThan(0);
    db.close();

    db = openDb(file); // simulates an app upgrade/restart: migrate() runs again
    const count2 = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect({ pubs: count2('publications'), outbox: count2('notification_outbox'), reports: count2('shift_reports'), migr: count2('schema_migrations') }).toEqual(before);
    expect(before.migr).toBe(MIGRATIONS.length);
    expect(getJson<any>(db, 'settings', 'app_config', {}).intake.formUrl).toBe('https://forms.office.com/r/EXAMPLE');
    expect(new SqliteLeaseStore(db).acquire('hold:test', 'h2', 3600, '2026-11-30T19:10:00.000Z')).toBe(false); // still held
    const again = await publishPeriod(db, cfg, { cadence: 'weekly', periodStart: EXAMPLE_WEEK, environment: 'demo', trigger: 'scheduled', actor: 't', ai: DEFAULT_AI_CONFIG, leases: new SqliteLeaseStore(db), holder: 'h1', now: () => '2026-11-30T20:00:00.000Z' });
    expect(again.status).toBe('unchanged');
    db.close();
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
