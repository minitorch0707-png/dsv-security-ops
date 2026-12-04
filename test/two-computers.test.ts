import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startRelay } from '../relay/src/node';
import type { MailMessage } from '../relay/src/core';
import { CHECKS } from '../src/core/form-schema';
import { openRuntime } from '../src/worker/runtime';
import { runCycle } from '../src/worker/jobs';
import { exceptionAction } from '../src/store/pipeline';
import { recordLocalAction } from '../src/worker/sharedActions';
import { DEFAULT_EMAIL } from '../src/worker/email';

const TOKEN = 'two-pc-feed-token-0123456789abcdef01';
const sent: MailMessage[] = [];
let base = '', close: () => Promise<void>;
beforeAll(async () => {
  const r = await startRelay({ port: 0, dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'two-')), 'r.sqlite'),
    cfg: { feedToken: TOKEN, maxPerIpPer10Min: 100, mail: { from: 'DSV Security Operations <briefings@example.test>', allowedTo: ['manager@example.test'], send: async (m) => { sent.push(m); return { id: `m${sent.length}` }; } } } });
  base = r.url; close = r.close;
});
afterAll(() => close());

const computer = (name: string) => {
  process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `pc-${name}-`));
  process.env.DSV_RELAY_TOKEN = TOKEN;
  const rt = openRuntime('dsv', { dbFile: ':memory:' });
  const a = structuredClone(rt.app); a.relay.baseUrl = base; a.relay.label = name; a.operatorName = name;
  a.email = { ...DEFAULT_EMAIL, enabled: true, to: 'manager@example.test', morning: false, enabledAtUtc: '2026-12-01T00:00:00Z' };
  rt.saveApp(a, 't');
  return rt;
};

describe('two paired computers (manager and security supervisor)', () => {
  it('both get every form; an item closed on one is closed on the other; each email is sent once', async () => {
    const manager = computer('Manager'), supervisor = computer('Security supervisor');
    const res = await fetch(`${base}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: randomUUID(), answers: {
      guard_name: 'Guard (TEST SUBMISSION)', submission_type: 'start_checklist', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon',
      ...Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good'])), 'check.cctv': 'issue_found', 'note.cctv': 'Camera 2 no picture (TEST)', 'sev.cctv': 'outage', followup_told: 'yes', attestation: 'confirmed' } }) });
    expect(res.status).toBe(200);

    const t1 = '2026-12-01T22:05:00Z';
    await runCycle(manager, { now: () => t1 });
    await runCycle(supervisor, { now: () => t1 });
    const exOf = (rt: typeof manager) => rt.db.prepare("SELECT id, status, resolved_by, resolution_note FROM exceptions WHERE check_key = 'cctv'").get() as any;
    expect(exOf(manager).status).toBe('open');
    expect(exOf(supervisor).status).toBe('open');
    expect(sent.filter((m) => /Camera 2|CCTV/i.test(m.subject + m.html))).toHaveLength(1); // alert sent once, not once per computer

    // the supervisor closes it on their computer (as the Issues page does)
    const at = '2026-12-02T14:00:00.000Z';
    const id = exOf(supervisor).id;
    exceptionAction(supervisor.db, id, 'resolve', 'Security supervisor', { note: 'Service came in; power to camera 2 restored (TEST)' }, () => at);
    recordLocalAction(supervisor, id, { action: 'resolve', actor: 'Security supervisor', at, payload: { note: 'Service came in; power to camera 2 restored (TEST)' } });

    expect((await runCycle(supervisor, { now: () => '2026-12-02T14:01:00Z' })).actions).toMatchObject({ sent: 1 });
    const c = await runCycle(manager, { now: () => '2026-12-02T14:02:00Z' });
    expect(c.actions).toMatchObject({ received: 1, applied: 1 });
    expect(exOf(manager)).toMatchObject({ status: 'resolved', resolved_by: 'Security supervisor', resolution_note: 'Service came in; power to camera 2 restored (TEST)' });
    const ev = manager.db.prepare("SELECT at_utc, actor FROM exception_events WHERE action = 'resolve'").get() as any;
    expect(ev).toEqual({ at_utc: at, actor: 'Security supervisor' }); // who and when, as done on the other computer
    expect((await runCycle(supervisor, { now: () => '2026-12-02T14:03:00Z' })).actions).toMatchObject({ received: 0, applied: 0 }); // its own action is not applied twice
    manager.close(); supervisor.close();
  });
});
