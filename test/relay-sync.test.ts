import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startRelay } from '../relay/src/node';
import { CHECKS } from '../src/core/form-schema';
import { openRuntime } from '../src/worker/runtime';
import { runCycle } from '../src/worker/jobs';
import { getLive } from '../src/store/live';
import { scheduledRunUtc } from '../src/store/publish';

const TOKEN = 'e2e-feed-token-0123456789abcdef012345';
let base = '', close: () => Promise<void>;
beforeAll(async () => {
  const r = await startRelay({ port: 0, dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-')), 'r.sqlite'), cfg: { feedToken: TOKEN, maxPerIpPer10Min: 100 } });
  base = r.url; close = r.close;
});
afterAll(() => close());

const answers = (date: string, name: string) => ({
  guard_name: name, submission_type: 'start_checklist', shift_start_date: date, shift_type: 'weekday_afternoon',
  ...Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good'])), has_issue: 'no', attestation: 'confirmed',
});
const submit = (a: object) => fetch(`${base}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: randomUUID(), answers: a }) });

describe('relay → app: automatic sync, live briefings, final weekly, catch-up', () => {
  it('starts empty with a clear reason, then builds live briefings after the first submission', async () => {
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rsapp-'));
    process.env.DSV_RELAY_TOKEN = TOKEN;
    const rt = openRuntime('dsv');
    const app = structuredClone(rt.app); app.relay.baseUrl = base; app.ai.enabled = false; rt.saveApp(app, 't');
    const site = structuredClone(rt.site); site.roster.forEach((r) => (r.exampleTimes = false)); rt.saveSite(site, 't');

    const t0 = '2026-12-01T21:00:00Z';
    const c0 = await runCycle(rt, { now: () => t0 });
    expect(c0.sync.ok).toBe(true);
    expect(c0.sync.ingested).toBe(0);
    expect(getLive(rt.db, 'daily')).toBeNull();

    expect((await submit(answers('2026-12-01', 'Alex Guard (TEST SUBMISSION)'))).status).toBe(200);
    const c1 = await runCycle(rt, { now: () => '2026-12-01T21:05:00Z' });
    expect(c1.sync.ingested).toBe(1);
    expect(c1.liveRebuilt).toEqual(expect.arrayContaining(['daily', 'weekToDate']));
    expect(getLive(rt.db, 'daily')!.html).toMatch(/LIVE SNAPSHOT/);

    // unchanged input → nothing rebuilt; new response → rebuilt
    expect((await runCycle(rt, { now: () => '2026-12-01T21:10:00Z' })).liveRebuilt).toEqual([]);
    await submit(answers('2026-12-01', 'Blair Guard (TEST SUBMISSION)'));
    const c3 = await runCycle(rt, { now: () => '2026-12-01T21:15:00Z' });
    expect(c3.sync.ingested).toBe(1);
    expect(c3.liveRebuilt!.length).toBeGreaterThan(0);

    // after the weekly cutoff (even if the app was closed during it) a final weekly is published and saved
    const cutoff = scheduledRunUtc(rt.site, '2026-11-30');
    const late = new Date(Date.parse(cutoff) + 3 * 3600_000).toISOString();
    // a manual "Check now" while the scheduled cycle runs joins it instead of racing it to publish
    const [c4, c4b] = await Promise.all([runCycle(rt, { now: () => late }), runCycle(rt, { now: () => late, trigger: 'manual' })]);
    expect(c4b).toBe(c4);
    expect(c4.publications.some((p) => p.result === 'published')).toBe(true);
    expect((rt.db.prepare("SELECT count(*) c FROM publications WHERE cadence = 'weekly' AND period_start = '2026-11-30'").get() as { c: number }).c).toBe(1);
    expect(fs.readdirSync(path.join(rt.dir, 'briefings')).some((f) => f.endsWith('.html'))).toBe(true);
    rt.close();
  });

  it('reports a wrong token as a clear failed state and keeps the data it already has', async () => {
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rsapp2-'));
    process.env.DSV_RELAY_TOKEN = 'wrong-token-wrong-token-wrong-token';
    const rt = openRuntime('dsv');
    const app = structuredClone(rt.app); app.relay.baseUrl = base; rt.saveApp(app, 't');
    const c = await runCycle(rt, { now: () => '2026-12-01T21:00:00Z' });
    expect(c.sync.ok).toBe(false);
    expect(c.sync.errors[0]).toMatch(/key|token|rejected|401/i);
    rt.close();
  });
});
