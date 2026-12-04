import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startRelay } from '../relay/src/node';
import { CHECKS } from '../src/core/form-schema';
import { openRuntime } from '../src/worker/runtime';
import { runCycle } from '../src/worker/jobs';
import { askReports } from '../src/core/chat';
import { archiveJson } from '../src/store/exports';
import { launchAgentPlist, schtasksCreateArgs } from '../src/main/background';

const TOKEN = 'chat-feed-token-0123456789abcdef0123';
async function seeded() {
  const relay = await startRelay({ port: 0, dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ch-')), 'r.sqlite'), cfg: { feedToken: TOKEN, maxPerIpPer10Min: 100 } });
  process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chapp-')); process.env.DSV_RELAY_TOKEN = TOKEN;
  const rt = openRuntime('dsv'); const a = structuredClone(rt.app); a.relay.baseUrl = relay.url; rt.saveApp(a, 't');
  const site = structuredClone(rt.site); site.roster.forEach((r) => (r.exampleTimes = false)); rt.saveSite(site, 't');
  const base = { submission_type: 'start_checklist', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon', attestation: 'confirmed' };
  const goodChecks = Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good']));
  const post = (answers: object) => fetch(`${relay.url}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: randomUUID(), answers }) });
  await post({ ...base, ...goodChecks, guard_name: 'Alex Rivera', has_issue: 'no' });
  await runCycle(rt, { now: () => '2026-12-01T21:05:00Z' });
  return { rt, relay };
}
const ai = { enabled: false, baseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', approvedModels: ['qwen3:4b'], connectTimeoutMs: 100, requestTimeoutMs: 1000 };

describe('Ask about reports', () => {
  it('answers from records with source IDs, and is honest when the records do not establish it', async () => {
    const { rt, relay } = await seeded();
    const a = await askReports(rt.db, { question: 'What did Alex Rivera report on 2026-12-01?', timeZone: rt.site.timeZone, ai, now: () => '2026-12-02T12:00:00Z' });
    expect(a.established).toBe(true); expect(a.sources.length).toBeGreaterThan(0); expect(a.answer).toContain(a.sources[0].displayId);
    const none = await askReports(rt.db, { question: 'Was the forklift in bay 9 damaged by a cyclone?', timeZone: rt.site.timeZone, ai, now: () => '2026-12-02T12:00:00Z' });
    expect(none.established).toBe(false); expect(none.sources).toEqual([]); expect(none.answer).toMatch(/do not establish/);
    rt.close(); await relay.close();
  });
  it('rejects a model answer that cites an unknown record and falls back; falls back when Ollama is down', async () => {
    const { rt, relay } = await seeded();
    const on = { ...ai, enabled: true };
    const lying: any = async () => ({ ok: true, status: 200, json: async () => ({ message: { content: JSON.stringify({ answer: 'Issue in DSV-XXX-9999', sources: ['DSV-XXX-9999'], established: true }) } }), text: async () => '' });
    const a = await askReports(rt.db, { question: 'What did Alex Rivera report?', timeZone: rt.site.timeZone, ai: on, fetchFn: lying });
    expect(a.mode).toBe('deterministic'); expect(a.fallbackReason).toMatch(/not retrieved|unknown/);
    const down: any = async () => { throw new Error('ECONNREFUSED'); };
    const b = await askReports(rt.db, { question: 'What did Alex Rivera report?', timeZone: rt.site.timeZone, ai: on, fetchFn: down });
    expect(b.mode).toBe('deterministic'); expect(b.fallbackReason).toMatch(/unavailable/); expect(b.sources.length).toBe(1);
    rt.close(); await relay.close();
  });
  it('is read-only: asking changes nothing in the database', async () => {
    const { rt, relay } = await seeded();
    const count = () => JSON.stringify(['intake_records', 'shift_reports', 'audit_events', 'exceptions'].map((t) => (rt.db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as any).c));
    const before = count(); await askReports(rt.db, { question: 'anything about Alex', timeZone: rt.site.timeZone, ai }); expect(count()).toBe(before);
    rt.close(); await relay.close();
  });
});

describe('Export archive', () => {
  it('contains the original submissions verbatim, reports, revisions and audit, with no credentials', async () => {
    const { rt, relay } = await seeded();
    const doc = JSON.parse(archiveJson(rt.db, { site: 'x', app: 't', exportedAtUtc: '2026-12-02T00:00:00Z' }));
    expect(doc.counts.originalSubmissions).toBe(1); expect(doc.originalSubmissions[0].raw).toBeTruthy(); expect(doc.originalSubmissions[0].answers.guard_name).toBe('Alex Rivera');
    expect(doc.reports.length).toBe(1); expect(Array.isArray(doc.revisionsAndCorrections)).toBe(true); expect(doc.audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(doc)).not.toContain(TOKEN);
    rt.close(); await relay.close();
  });
});

describe('background job registration', () => {
  it('builds the Windows scheduled task and macOS LaunchAgent for the headless one-shot mode', () => {
    const a = schtasksCreateArgs('C:\\Program Files\\DSV\\DSV Security Operations.exe', 5);
    expect(a).toEqual(expect.arrayContaining(['/Create', '/SC', 'MINUTE', '/MO', '5', '/F']));
    expect(a[a.indexOf('/TR') + 1]).toBe('"C:\\Program Files\\DSV\\DSV Security Operations.exe" --background --once');
    const p = launchAgentPlist('/Applications/DSV Security Operations.app/Contents/MacOS/DSV Security Operations', 5);
    expect(p).toContain('<string>--background</string>'); expect(p).toContain('<integer>300</integer>');
  });
});
