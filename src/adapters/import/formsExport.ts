/**
 * Microsoft Forms response export (Excel "Open in Excel" download, or CSV) → IntakeEnvelopes.
 *
 * Forms export columns: ID, Start time, Completion time, Email, Name, [Last modified time], then one
 * column per question headed with the question text. With "Anyone can respond" Email/Name are
 * "anonymous"; the guard's self-reported name comes from the form's own question and is labelled so.
 * The Completion time is the submission timestamp captured by Forms.
 * Rows are never altered: the original row is stored with the record and the file is archived by the app.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { DateTime } from 'luxon';
import { FORM_SCHEMA_VERSION, ALL_QUESTIONS } from '../../core/form-schema';
const QUESTIONS = ALL_QUESTIONS.filter((q) => !q.key.startsWith('note.')); // per-check notes share one title
import type { IntakeEnvelope } from '../../core/types';
import { parseCsv, toCode, type ImportRowError } from './import';
import { readXlsx, type Cell } from './xlsx';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const byTitle = new Map(QUESTIONS.map((q) => [norm(q.title), q]));
const DATE_KEYS = new Set(QUESTIONS.filter((q) => q.type === 'date').map((q) => q.key));

export type FormsImportOptions = { environment: 'demo' | 'dsv'; formLabel: string; exportTimeZone: string; sourceName: string; receivedAtUtc?: string };

/** Excel serial day number → civil date/time parts (no time zone). */
function serialToObject(n: number) {
  const ms = Math.round((n - 25569) * 86400 * 1000);
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

/** A Forms timestamp cell → UTC ISO, interpreting a zone-less value in `zone`. null if not understood. */
export function parseFormsTime(c: Cell, zone: string): { utc: string; raw: string } | null {
  if (c === null || c === '') return null;
  let dt: DateTime;
  if (typeof c === 'number') dt = DateTime.fromObject(serialToObject(c), { zone });
  else {
    const s = c.trim();
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) dt = DateTime.fromISO(s, { zone });
    else {
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i.exec(s);
      if (!m) return null;
      let [, a, b, y, hh, mm, ss, ap] = m; let h = +hh;
      if (ap) h = (h % 12) + (/p/i.test(ap) ? 12 : 0);
      const year = +y < 100 ? 2000 + +y : +y;
      dt = DateTime.fromObject({ year, month: +a, day: +b, hour: h, minute: +mm, second: ss ? +ss : 0 }, { zone }); // Forms exports month-first
    }
  }
  return dt.isValid ? { utc: dt.toUTC().toISO()!, raw: typeof c === 'number' ? String(c) : c } : null;
}

/** Date-question cell → YYYY-MM-DD. Day/month-ambiguous text is resolved against the completion date, else rejected. */
export function parseFormsDate(c: Cell, completionUtc: string, zone: string): { ok: true; date: string } | { ok: false; why: string } {
  if (typeof c === 'number') { const o = serialToObject(c); return { ok: true, date: DateTime.fromObject({ year: o.year, month: o.month, day: o.day }).toISODate()! }; }
  const s = String(c).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) { const d = DateTime.fromISO(s.slice(0, 10)); return d.isValid ? { ok: true, date: d.toISODate()! } : { ok: false, why: `Unreadable date "${s}"` }; }
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s);
  if (!m) return { ok: false, why: `Unreadable date "${s}"` };
  const year = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  const comp = DateTime.fromISO(completionUtc, { zone: 'utc' }).setZone(zone).startOf('day');
  const near = (d: DateTime) => d.isValid && d.diff(comp, 'days').days >= -3 && d.diff(comp, 'days').days <= 1;
  const mdy = DateTime.fromObject({ year, month: +m[1], day: +m[2] }), dmy = DateTime.fromObject({ year, month: +m[2], day: +m[1] });
  const a = near(mdy), b = near(dmy);
  if (mdy.isValid && dmy.isValid && mdy.toISODate() === dmy.toISODate()) return { ok: true, date: mdy.toISODate()! };
  if (a && !b) return { ok: true, date: mdy.toISODate()! };
  if (b && !a) return { ok: true, date: dmy.toISODate()! };
  return { ok: false, why: `Date "${s}" is ambiguous (day/month order) and does not match the completion time` };
}

export function cellsToEnvelopes(rows: Cell[][], o: FormsImportOptions): { envelopes: IntakeEnvelope[]; errors: ImportRowError[]; unknownColumns: string[]; rowCount: number } {
  const errors: ImportRowError[] = [];
  if (!rows.length) return { envelopes: [], errors: [{ row: 0, message: 'The file is empty.' }], unknownColumns: [], rowCount: 0 };
  const head = rows[0].map((h) => (h === null ? '' : String(h)));
  const col = (name: string) => head.findIndex((h) => norm(h) === name);
  const iId = col('id'), iDone = col('completion time');
  if (iId < 0 || iDone < 0) return { envelopes: [], errors: [{ row: 1, message: 'This does not look like a Microsoft Forms export (needs "ID" and "Completion time" columns).' }], unknownColumns: [], rowCount: 0 };
  const known = new Set(['id', 'start time', 'completion time', 'email', 'name', 'last modified time']);
  const qCols = head.map((h, i) => ({ i, q: byTitle.get(norm(h)) })).filter((x) => x.q);
  const unknownColumns = head.filter((h) => h && !known.has(norm(h)) && !byTitle.has(norm(h)));
  const missing = ['guard_name', 'submission_type', 'shift_start_date', 'shift_type'].filter((k) => !qCols.some((x) => x.q!.key === k));
  if (missing.length) errors.push({ row: 1, message: `The form is missing expected question(s): ${missing.join(', ')}. Was the form changed from the supplied setup?` });
  const received = o.receivedAtUtc ?? new Date().toISOString();
  const envelopes: IntakeEnvelope[] = [];
  let rowCount = 0;
  rows.slice(1).forEach((r, k) => {
    if (!r.some((c) => c !== null && c !== undefined && c !== '')) return;
    rowCount++;
    const rowNo = k + 2;
    const id = r[iId];
    if (id === null || id === undefined || id === '') return void errors.push({ row: rowNo, message: 'Missing response ID' });
    const done = parseFormsTime(r[iDone], o.exportTimeZone);
    if (!done) return void errors.push({ row: rowNo, message: `Completion time "${r[iDone]}" is not understood` });
    const answers: Record<string, unknown> = {};
    let bad: string | null = null;
    for (const { i, q } of qCols) {
      const c = r[i];
      if (c === null || c === undefined || c === '') continue;
      if (DATE_KEYS.has(q!.key)) { const d = parseFormsDate(c, done.utc, o.exportTimeZone); if (!d.ok) { bad = d.why; break; } answers[q!.key] = d.date; }
      else answers[q!.key] = q!.choices ? toCode(q!.key, String(c).trim()) : String(c).trim();
    }
    if (bad) return void errors.push({ row: rowNo, message: bad });
    const record: Record<string, Cell> = {};
    head.forEach((h, i) => { if (h) record[h] = r[i] ?? null; });
    const guard = typeof answers['guard_name'] === 'string' ? (answers['guard_name'] as string) : null;
    const email = col('email') >= 0 ? r[col('email')] : null;
    envelopes.push({
      transport: 'forms-export', environment: o.environment, tenantId: 'forms-export', formId: o.formLabel, responseId: String(id),
      schemaVersion: FORM_SCHEMA_VERSION,
      responder: { upn: null, displayName: guard, source: 'self_reported' },
      submittedAt: { raw: done.raw, utc: done.utc, source: 'forms_completionTime' },
      receivedAtUtc: received, answers,
      raw: { source: path.basename(o.sourceName), row: rowNo, formsEmail: typeof email === 'string' ? email : null, record },
    });
  });
  return { envelopes, errors, unknownColumns, rowCount };
}

export function readFormsExport(file: string, o: Omit<FormsImportOptions, 'sourceName'>) {
  const buf = fs.readFileSync(file);
  const isXlsx = buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b;
  const rows: Cell[][] = isXlsx ? readXlsx(buf) : parseCsv(buf.toString('utf8')).map((r) => r.map((c) => (c === '' ? null : c)));
  return { ...cellsToEnvelopes(rows, { ...o, sourceName: file }), sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf };
}
