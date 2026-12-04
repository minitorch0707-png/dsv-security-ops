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
import { DEFAULT_EMAIL } from '../src/worker/email';

const TOKEN = 'email-feed-token-0123456789abcdef0123';
const sent: (MailMessage & { from: string })[] = [];
let base = '', close: () => Promise<void>;
let mailOn = true;
beforeAll(async () => {
  const r = await startRelay({
    port: 0, dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'em-')), 'r.sqlite'),
    cfg: { feedToken: TOKEN, maxPerIpPer10Min: 100, get mail() { return mailOn ? { from: 'DSV Security Operations <briefings@example.test>', allowedTo: ['manager@example.test'], send: async (m: MailMessage & { from: string }) => { sent.push(m); return { id: `m${sent.length}` }; } } : null; } },
  });
  base = r.url; close = r.close;
});
afterAll(() => close());

const submit = (name: string) => fetch(`${base}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: randomUUID(), answers: {
  guard_name: name, submission_type: 'start_checklist', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon',
  ...Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good'])), attestation: 'confirmed' } }) });
const mail = (to: string[], tok = TOKEN) => fetch(`${base}/api/mail`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ to, subject: 's', html: '<p>x</p>', text: 'x', attachments: [], idempotencyKey: 'k' }) });

describe('briefing email', () => {
  it('relay: needs the feed key, only mails allow-listed recipients, says when mail is not set up', async () => {
    expect((await mail(['manager@example.test'], 'wrong-token-0123456789abcdef0')).status).toBe(401);
    expect((await mail(['someone.else@example.test'])).status).toBe(403);
    expect((await mail(['Manager@example.test'])).status).toBe(200);
    mailOn = false;
    expect(await (await mail(['manager@example.test'])).json()).toMatchObject({ error: 'mail_not_configured' });
    mailOn = true;
    sent.length = 0;
  });

  it('is off by default (nothing queued or sent); when on, each new form sends the updated briefing once', async () => {
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'emapp-'));
    process.env.DSV_RELAY_TOKEN = TOKEN;
    const rt = openRuntime('dsv');
    expect(rt.app.email).toEqual(DEFAULT_EMAIL);
    const a = structuredClone(rt.app); a.relay.baseUrl = base; a.email = { ...DEFAULT_EMAIL, to: 'manager@example.test', everyForm: true }; rt.saveApp(a, 't');

    await submit('Alex Guard (TEST SUBMISSION)');
    const c1 = await runCycle(rt, { now: () => '2026-12-01T22:05:00Z' });
    expect(c1.sync.ingested).toBe(1);
    expect(c1.email).toMatchObject({ queued: 0, sent: 0, skipped: 'email is off' });
    expect(sent).toHaveLength(0);

    const b = structuredClone(rt.app); b.email!.enabled = true; b.email!.alerts = false; rt.saveApp(b, 't');
    await submit('Blair Guard (TEST SUBMISSION)');
    const c2 = await runCycle(rt, { now: () => '2026-12-01T22:10:00Z' });
    expect(c2.email).toMatchObject({ queued: 1, sent: 1, failed: 0 });
    expect(sent[0].to).toEqual(['manager@example.test']);
    expect(sent[0].subject).toMatch(/security briefing — Tue 1 Dec 2026 \(updated: new form/);
    expect(sent[0].html).toMatch(/LIVE SNAPSHOT/);

    expect((await runCycle(rt, { now: () => '2026-12-01T22:15:00Z' })).email).toMatchObject({ queued: 0, sent: 0 }); // no new form, no email
    rt.close();
  });
});
