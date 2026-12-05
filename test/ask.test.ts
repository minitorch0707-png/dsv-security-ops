import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG as cfg } from '../src/core/config';
import { openDb } from '../src/store/db';
import { exceptionAction, ingest } from '../src/store/pipeline';
import { evaluateCoverageExceptions } from '../src/store/snapshot';
import { ask, parseRanges } from '../src/store/ask';
import { syntheticExampleWeek, syntheticPriorWeek, EXAMPLE_WEEK } from '../fixtures/synthetic';

const ai = { enabled: false, baseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', approvedModels: ['qwen3:4b'], connectTimeoutMs: 100, requestTimeoutMs: 1000 };
const NOW = '2026-12-01T15:00:00Z'; // Tuesday
function seeded() {
  const db = openDb(':memory:');
  for (const e of syntheticPriorWeek(cfg)) ingest(db, cfg, e);
  const wk = syntheticExampleWeek(cfg);
  for (const e of wk.envelopes) ingest(db, cfg, e);
  evaluateCoverageExceptions(db, cfg, EXAMPLE_WEEK, '2026-11-30', () => NOW);
  const ex = db.prepare("SELECT id, display_id FROM exceptions WHERE check_key='exterior_lighting'").get() as any;
  exceptionAction(db, ex.id, 'assign', 'manager@example.test', { owner: 'Facilities (J. Doe)', note: 'Electrician booked' }, () => '2026-11-25T15:00:00Z');
  return { db, wk, lightEx: ex.display_id as string };
}
const q = (db: any, question: string, context = {}, o: any = {}) => ask(db, cfg, { question, context, ai, now: () => NOW, ...o });

describe('Ask: dates', () => {
  it('understands relative ranges', () => {
    const r = (s: string) => parseRanges(s, '2026-12-01').map((x) => `${x.from}..${x.to}`);
    expect(r('last weekend')).toEqual(['2026-11-28..2026-11-29']);
    expect(r('last week')).toEqual(['2026-11-23..2026-11-29']);
    expect(r('yesterday')).toEqual(['2026-11-30..2026-11-30']);
    expect(r('between Nov 24 and Nov 26')).toEqual(['2026-11-24..2026-11-26']);
    expect(r('since 2026-11-20')).toEqual(['2026-11-20..2026-12-01']);
    expect(r('last 3 days')).toEqual(['2026-11-29..2026-12-01']);
    expect(r('on Friday')).toEqual(['2026-11-27..2026-11-27']);
    expect(parseRanges('this weekend', '2026-11-29').map((x) => x.from)).toEqual(['2026-11-28']);
  });
});

describe('Ask: real questions over the archive', () => {
  it('what needs my attention: unresolved issues first, with when, owner and sources; missing reports and review queue', async () => {
    const { db, lightEx } = seeded();
    const a = await q(db, 'What needs my attention right now?');
    expect(a.intent).toBe('attention'); expect(a.established).toBe(true);
    const lines = a.answer.split('\n');
    expect(lines[0]).toBe('2 unresolved issues, most important first:');
    expect(lines[1]).toMatch(new RegExp(`^1\\. URGENT: Exterior lights — ".*"\\. First reported Mon Nov 23 \\d\\d:\\d\\d, on 2 shifts; not yet acknowledged; owner Facilities \\(J\\. Doe\\)\\. \\[${lightEx}\\]`));
    expect(a.answer).toMatch(/Missing reports in the last 7 days \(5\): Wed Nov 25 afternoon \[DSV-BRA-20261125-02\]/);
    expect(a.sources.find((s) => s.displayId === lightEx)?.kind).toBe('exception');
    expect(a.sources.find((s) => s.displayId === 'DSV-BRA-20261125-02')?.kind).toBe('slot');
  });

  it("which shifts didn't submit: computed per range, including weekends", async () => {
    const { db } = seeded();
    const w = await q(db, "Which shifts didn't submit last weekend?");
    expect(w.intent).toBe('coverage'); expect(w.answer).toMatch(/^Last weekend \(Sat Nov 28 – Sun Nov 29\): 4 of 4 shifts due submitted\.\nEvery shift that was due submitted a report\.$/);
    const l = await q(db, 'Which shifts did not submit last week?');
    expect(l.answer).toMatch(/18 of 19 shifts due submitted/); expect(l.answer).toMatch(/Did not submit \(1\): Wed Nov 25 afternoon \[DSV-BRA-20261125-02\]/);
    expect(l.answer).toMatch(/Late \(1\): Thu Nov 26 morning \[DSV-BRA-20261126-01\]/);
  });

  it('follow-ups: "has this happened before?" then "what was done about it?" keep the subject', async () => {
    const { db, lightEx } = seeded();
    const h = await q(db, 'Has this lighting issue happened before?');
    expect(h.intent).toBe('history'); expect(h.answer).toMatch(/^Exterior lights: 1 separate case reported on 2 shifts \(shift dates Tue Nov 24 to Wed Nov 25\) in the whole archive\./);
    expect(h.answer).toMatch(/So yes — it has happened before\./);
    const d = await q(db, 'What was done about it?', h.context);
    expect(d.intent).toBe('actions');
    expect(d.answer).toMatch(new RegExp(`^Exterior lights \\[${lightEx}\\] — not yet acknowledged, owner Facilities \\(J\\. Doe\\)\\.`));
    expect(d.answer).toMatch(/Guard's immediate action .*"Reported to supervisor by radio\."/);
    expect(d.answer).toMatch(/Owner assigned by manager@example\.test — "owner=Facilities \(J\. Doe\); Electrician booked"/);
    expect(d.answer).toMatch(/Update .*"Facilities contacted about pole L-9 \(fictional\)" \(in progress\) \[DSV-BRA-20261125-03-U1\]/);
    expect(d.answer).not.toMatch(/system:/);
  });

  it('compares periods and counts from the data', async () => {
    const { db } = seeded();
    const c = await q(db, 'Compare last week with the week before');
    expect(c.answer.split('\n').slice(0, 6)).toEqual(['Last week (Mon Nov 23 – Sun Nov 29) compared with the period before (Mon Nov 16 – Sun Nov 22):', 'Shifts submitted: 18 vs 19', 'Missing: 1 vs 0', 'Late: 1 vs 0', 'Reports with an issue: 2 vs 0', 'New issue cases: 1 vs 0']);
    const n = await q(db, 'How many reports had issues last week?');
    expect(n.answer).toMatch(/^2 reports with issues last week \(Mon Nov 23 – Sun Nov 29\), out of 18 reports:/);
  });

  it('answers about one record, and says when the records do not establish an answer', async () => {
    const { db } = seeded();
    const r = await q(db, 'Tell me about DSV-BRA-20261126-01');
    expect(r.answer).toMatch(/^\[DSV-BRA-20261126-01\] Start-of-shift checklist for Thu Nov 26 morning, submitted Thu Nov 26 \d\d:\d\d \(late\)/);
    const none = await q(db, 'Was the forklift damaged?');
    expect(none.established).toBe(false); expect(none.sources).toEqual([]); expect(none.answer).toMatch(/do not establish/);
    const vague = await q(db, 'What was done about the thing?');
    expect(vague.established).toBe(false);
  });

  it('local model may only reword: wrong numbers or unknown IDs are discarded; good wording is kept', async () => {
    const { db } = seeded();
    const on = { ...ai, enabled: true };
    const reply = (answer: string): any => async () => ({ ok: true, status: 200, json: async () => ({ message: { content: JSON.stringify({ answer }) } }) });
    const good = await q(db, 'Which shifts did not submit last week?', {}, { ai: on, fetchFn: reply('Last week 18 of 19 shifts submitted. Missing: Wed Nov 25 afternoon [DSV-BRA-20261125-02]. One was late [DSV-BRA-20261126-01].') });
    expect(good.mode).toBe('ollama'); expect(good.sources.length).toBe(2);
    const badNum = await q(db, 'Which shifts did not submit last week?', {}, { ai: on, fetchFn: reply('Last week 17 of 19 shifts submitted [DSV-BRA-20261125-02].') });
    expect(badNum.mode).toBe('deterministic'); expect(badNum.fallbackReason).toMatch(/number \(17\)/);
    const badId = await q(db, 'Which shifts did not submit last week?', {}, { ai: on, fetchFn: reply('Missing [DSV-BRA-20261199-09].') });
    expect(badId.mode).toBe('deterministic'); expect(badId.fallbackReason).toMatch(/not a cited record/);
    const down = await q(db, 'Which shifts did not submit last week?', {}, { ai: on, fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
    expect(down.mode).toBe('deterministic'); expect(down.fallbackReason).toMatch(/Ollama unavailable/); expect(down.answer).toMatch(/18 of 19/);
  });

  it('is read-only', async () => {
    const { db } = seeded();
    const count = () => JSON.stringify(['intake_records', 'shift_reports', 'audit_events', 'exceptions', 'exception_events'].map((t) => (db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as any).c));
    const before = count();
    for (const s of ['What needs my attention?', 'Compare last week with the week before', 'What was done about the lighting?']) await q(db, s);
    expect(count()).toBe(before);
  });
});
