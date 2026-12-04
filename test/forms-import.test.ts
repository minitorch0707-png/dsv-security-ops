import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { CHECKS, ALL_QUESTIONS as QUESTIONS } from '../src/core/form-schema';
import { cellsToEnvelopes, parseFormsDate, parseFormsTime, readFormsExport } from '../src/adapters/import/formsExport';
import { readXlsx } from '../src/adapters/import/xlsx';
import { openDb } from '../src/store/db';
import { ingest } from '../src/store/pipeline';
import { buildXlsx } from './helpers/xlsx-writer';

const cfg = DEFAULT_SITE_CONFIG;
const title = (k: string) => QUESTIONS.find((q) => q.key === k)!.title;
const HEAD = ['ID', 'Start time', 'Completion time', 'Email', 'Name', title('guard_name'), title('submission_type'), title('shift_start_date'), title('shift_type'), ...CHECKS.map((c) => title(`check.${c.key}`)), title('has_issue'), title('affected_checks'), title('issue_details'), title('urgency'), title('outage_category'), title('immediate_action'), title('action_state'), title('management_notified'), title('attestation')];
// Excel serial for 2026-12-01 18:05:00 (America/Toronto wall clock) = 46357.75347…
const serial = (y: number, m: number, d: number, hh: number, mm: number) => Math.round(((Date.UTC(y, m - 1, d, hh, mm) - Date.UTC(1899, 11, 30)) / 86400000) * 1e8) / 1e8;
const row = (id: number, o: { when: number; guard?: string; date?: string | number; shift?: string; gates?: string; issue?: boolean }) => [
  id, o.when - 0.0004, o.when, 'anonymous', '', o.guard ?? 'Test Guard (TEST SUBMISSION)', 'Start-of-shift checklist', o.date ?? '2026-12-01', o.shift ?? 'Weekday afternoon',
  ...CHECKS.map((c) => (c.key === 'site_gates' ? o.gates ?? 'Good' : 'Good')),
  o.issue ? 'Yes' : 'No', o.issue ? 'Designated site gates;Other / separate observation;' : null, o.issue ? 'site_gates: arm does not close (TEST).' : null, o.issue ? 'Current outage' : null, o.issue ? 'Gate damage or failure' : null, o.issue ? 'Told supervisor by phone' : null, o.issue ? 'Open' : null, o.issue ? 'Yes' : null, 'I confirm',
];

describe('Microsoft Forms export import', () => {
  const sheet = [HEAD, row(1, { when: serial(2026, 12, 1, 15, 5), issue: true, gates: 'Issue found' }), row(2, { when: serial(2026, 12, 2, 6, 58), shift: 'Weekday morning', date: '2026-12-02' })];

  it('reads a stored or deflated xlsx written like Forms does', () => {
    for (const compress of [false, true]) {
      const rows = readXlsx(buildXlsx(sheet, { compress }));
      expect(rows[0][0]).toBe('ID');
      expect(rows[1][2]).toBeCloseTo(serial(2026, 12, 1, 15, 5), 6);
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveLength(HEAD.length); // > 26 columns: AA, AB… addressing
      expect(rows[0][HEAD.length - 1]).toBe(HEAD[HEAD.length - 1]);
    }
    expect(() => readXlsx(Buffer.from('not a zip at all, definitely not'))).toThrow(/not an Excel/);
  });

  it('blank cells (skipped form branches) stay empty and a clean checklist is accepted, not sent to review', () => {
    const { envelopes } = cellsToEnvelopes(readXlsx(buildXlsx(sheet)), { environment: 'dsv', formLabel: 'f1', exportTimeZone: 'America/Toronto', sourceName: 'x.xlsx' });
    const clean = envelopes[1];
    expect(Object.values(clean.answers)).not.toContain('undefined');
    expect(clean.answers['issue_details']).toBeUndefined();
    const db = openDb(':memory:');
    expect(ingest(db, cfg, clean).status).toBe('accepted');
  });

  it('maps rows to envelopes: self-reported guard, Forms completion time, original row kept', () => {
    const { envelopes, errors } = cellsToEnvelopes(readXlsx(buildXlsx(sheet)), { environment: 'dsv', formLabel: 'f1', exportTimeZone: 'America/Toronto', sourceName: 'x.xlsx' });
    expect(errors).toEqual([]);
    const e = envelopes[0];
    expect(e.responder).toMatchObject({ upn: null, displayName: 'Test Guard (TEST SUBMISSION)', source: 'self_reported' });
    expect(e.submittedAt.source).toBe('forms_completionTime');
    expect(e.submittedAt.utc).toBe('2026-12-01T20:05:00.000Z'); // 15:05 EST
    expect(e.answers['check.site_gates']).toBe('issue_found');
    expect(e.answers['affected_checks']).toEqual(['site_gates', 'other']);
    expect((e.raw as any).record['ID']).toBe(1);
  });

  it('end to end: import, re-import and overlapping import never duplicate; records searchable by date and shift', () => {
    const db = openDb(':memory:');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-'));
    const f1 = path.join(dir, 'a.xlsx'), f2 = path.join(dir, 'b.xlsx');
    fs.writeFileSync(f1, buildXlsx(sheet));
    fs.writeFileSync(f2, buildXlsx([...sheet, row(3, { when: serial(2026, 12, 3, 15, 2), date: '2026-12-03' })]));
    const run = (f: string) => readFormsExport(f, { environment: 'dsv', formLabel: 'f1', exportTimeZone: 'America/Toronto' }).envelopes.map((e) => ingest(db, cfg, e).duplicateDelivery);
    expect(run(f1)).toEqual([false, false]);
    expect(run(f1)).toEqual([true, true]);
    expect(run(f2)).toEqual([true, true, false]);
    const reps = db.prepare('SELECT service_date, shift_type, status FROM shift_reports ORDER BY service_date').all() as any[];
    expect(reps.map((r) => `${r.service_date}/${r.shift_type}`)).toEqual(['2026-12-01/weekday_afternoon', '2026-12-02/weekday_morning', '2026-12-03/weekday_afternoon']);
    expect(db.prepare("SELECT COUNT(*) c FROM exceptions WHERE urgent = 1").get()).toMatchObject({ c: 1 });
    expect(db.prepare('SELECT identity_source s FROM intake_records LIMIT 1').get()).toMatchObject({ s: 'self_reported' });
  });

  it('time and date parsing: serials, text, and day/month ambiguity', () => {
    expect(parseFormsTime('12/1/26 3:05:09 PM', 'America/Toronto')?.utc).toBe('2026-12-01T20:05:09.000Z');
    expect(parseFormsTime('garbage', 'America/Toronto')).toBeNull();
    const done = '2026-12-03T20:00:00.000Z';
    expect(parseFormsDate('2026-12-02', done, 'America/Toronto')).toEqual({ ok: true, date: '2026-12-02' });
    expect(parseFormsDate('12/2/2026', done, 'America/Toronto')).toEqual({ ok: true, date: '2026-12-02' });
    expect(parseFormsDate('2/12/2026', done, 'America/Toronto')).toEqual({ ok: true, date: '2026-12-02' }); // d/m, only that reading is near completion
    expect(parseFormsDate('5/6/2026', done, 'America/Toronto').ok).toBe(false);
  });

  it('flags a non-Forms file and rows it cannot trust instead of guessing', () => {
    expect(cellsToEnvelopes([['a', 'b']], { environment: 'dsv', formLabel: 'f', exportTimeZone: 'America/Toronto', sourceName: 'z' }).errors[0].message).toMatch(/Microsoft Forms export/);
    const bad = [HEAD, row(9, { when: serial(2026, 12, 3, 15, 0), date: '5/6/2026' })];
    const r = cellsToEnvelopes(readXlsx(buildXlsx(bad)), { environment: 'dsv', formLabel: 'f', exportTimeZone: 'America/Toronto', sourceName: 'z' });
    expect(r.envelopes).toHaveLength(0);
    expect(r.errors[0].message).toMatch(/ambiguous/);
  });
});

describe('clear test data', () => {
  it('reset empties records/briefings but keeps the form link and confirmed shift times', async () => {
    const { openRuntime, resetArchive } = await import('../src/worker/runtime');
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-'));
    const rt = openRuntime('dsv');
    const a = structuredClone(rt.app); a.intake.formUrl = 'https://forms.office.com/r/abc'; rt.saveApp(a, 't');
    const { envelopes } = cellsToEnvelopes(readXlsx(buildXlsx([HEAD, row(1, { when: serial(2026, 12, 1, 15, 5) })])), { environment: 'dsv', formLabel: 'f', exportTimeZone: 'America/Toronto', sourceName: 'x' });
    ingest(rt.db, rt.site, envelopes[0]);
    expect((rt.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as any).c).toBe(1);
    resetArchive(rt);
    const rt2 = openRuntime('dsv');
    expect((rt2.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as any).c).toBe(0);
    expect((rt2.db.prepare('SELECT COUNT(*) c FROM shift_reports').get() as any).c).toBe(0);
    expect(rt2.app.intake.formUrl).toBe('https://forms.office.com/r/abc');
    rt2.close();
  });
});
