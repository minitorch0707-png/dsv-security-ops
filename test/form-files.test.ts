import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { slotsForServiceRange } from '../src/core/roster';
import { ingest } from '../src/store/pipeline';
import { openRuntime } from '../src/worker/runtime';
import { safeName, saveFormFiles } from '../src/worker/formFiles';
import { startChecklist } from '../fixtures/synthetic';

const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

describe('audit folder: every form saved as dated PDF + JSON', () => {
  it('writes each form once into year/month folders, with the full answers', async () => {
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-app-'));
    const rt = openRuntime('demo', { dbFile: ':memory:' });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-out-'));
    expect((await saveFormFiles(rt)).folder).toBeNull(); // no folder configured: nothing written
    rt.defaultFormsDir = folder;
    rt.pdf = async (html) => Buffer.from('%PDF-fake ' + html.length);
    const slot = slotsForServiceRange(rt.site, '2026-12-01', '2026-12-01').find((s) => s.shiftType === 'weekday_morning')!;
    ingest(rt.db, rt.site, startChecklist(slot, { guard: { upn: 'g@example.test', name: 'Guard: A/B (synthetic)' } }));

    const r1 = await saveFormFiles(rt);
    expect(r1).toMatchObject({ written: 1, pending: 0, error: null });
    const files = walk(folder);
    expect(files.map((f) => path.relative(folder, f).split(path.sep).slice(0, 2).join('/'))).toEqual(['2026/2026-12 December', '2026/2026-12 December']);
    const json = files.find((f) => f.endsWith('.json'))!;
    expect(path.basename(json)).toMatch(/^2026-12-01 .* — DSV-BRA-20261201-01 — Guard A B \(synthetic\)\.json$/);
    const j = JSON.parse(fs.readFileSync(json, 'utf8'));
    expect(j.originalAnswers['check.exterior_lighting']).toBeDefined();
    expect(j.checks.length).toBeGreaterThan(0);
    expect(files.some((f) => f.endsWith('.pdf'))).toBe(true);

    expect((await saveFormFiles(rt)).written).toBe(0); // already saved
    rt.db.prepare('UPDATE shift_reports SET revision = 2').run();
    expect((await saveFormFiles(rt)).written).toBe(1); // a corrected form is added next to the original
    expect(walk(folder)).toHaveLength(4);
    rt.close();
  });

  it('makes names safe on Windows and Mac', () => {
    expect(safeName('a<b>:c"d/e\\f|g?h*i. ')).toBe('a b c d e f g h i');
  });
});
