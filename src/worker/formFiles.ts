/**
 * Audit folder: every shift form ever received is written to an ordinary folder on this computer
 * (default Documents/DSV Shift Forms), one dated PDF and one complete JSON per submission, so it can
 * be handed over for an audit without opening this app. Files are only ever added: a corrected
 * record gets a new "rN" file next to the original.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DateTime } from 'luxon';
import { SHIFT_TYPES } from '../core/form-schema';
import { recordDetail, recordPrintHtml } from '../store/exports';
import { audit } from '../store/pipeline';
import type { Runtime } from './runtime';

const KIND: Record<string, string> = { start_checklist: 'End-of-shift checklist', shift_update: 'Shift note', correction: 'Correction' };
const shiftName = (c: string | null) => SHIFT_TYPES.find((s) => s.code === c)?.label ?? 'Unknown shift';
/** Safe on Windows and Mac: no reserved characters, no trailing dots/spaces, bounded length. */
export const safeName = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120);

export function formsFolder(rt: Runtime): string | null {
  return rt.app.output?.formsFolder || rt.defaultFormsDir || null;
}

export type FormFilesResult = { folder: string | null; written: number; pending: number; error: string | null };

/** Writes any forms not yet in the audit folder (or with a newer revision). Bounded per call so a large backlog never stalls a cycle. */
export async function saveFormFiles(rt: Runtime, opts: { limit?: number } = {}): Promise<FormFilesResult> {
  const folder = formsFolder(rt);
  if (!folder) return { folder: null, written: 0, pending: 0, error: null };
  const todo = rt.db.prepare(`SELECT r.id, r.revision FROM shift_reports r LEFT JOIN form_files f ON f.report_id = r.id
    WHERE f.report_id IS NULL OR f.revision < r.revision ORDER BY r.submitted_at_utc`).all() as { id: string; revision: number }[];
  let written = 0;
  const z = rt.site.timeZone;
  try {
    for (const t of todo.slice(0, opts.limit ?? 100)) {
      const d = recordDetail(rt.db, t.id);
      if (!d) continue;
      const r = d.report;
      const sub = DateTime.fromISO(r.submitted_at_utc).setZone(z);
      const day = r.shift_start_date ?? sub.toISODate()!;
      const dir = path.join(folder, day.slice(0, 4), `${day.slice(0, 7)} ${DateTime.fromISO(day).toFormat('LLLL')}`);
      fs.mkdirSync(dir, { recursive: true });
      const guard = d.intake?.responder_name ?? '';
      const base = path.join(dir, safeName(`${day} ${shiftName(r.shift_type)} — ${KIND[r.kind] ?? r.kind} — ${r.display_id}${r.revision > 1 ? ` r${r.revision}` : ''}${guard ? ` — ${guard}` : ''}`));
      const json = {
        record: r.display_id, revision: r.revision, kind: KIND[r.kind] ?? r.kind, status: r.status, statusReason: r.status_reason ?? null,
        shift: shiftName(r.shift_type), shiftStartDate: r.shift_start_date, serviceDate: r.service_date, timeliness: r.timeliness,
        submittedLocal: sub.toFormat("yyyy-MM-dd HH:mm ZZZZ"), submittedUtc: r.submitted_at_utc, receivedUtc: r.received_at_utc,
        guardSelfReported: guard || null, site: rt.site.displayName, timeZone: z,
        originalAnswers: d.intake ? JSON.parse(d.intake.answers_json) : null,
        checks: d.normalized.checks, followUp: d.exceptions.map((e) => ({ id: e.display_id, title: e.title, status: e.status, owner: e.owner ?? null, urgent: !!e.urgent })),
        validation: d.normalized.issues, revisions: d.revisions.map((v) => ({ revision: v.revision, at: v.changed_at_utc, by: v.changed_by, reason: v.reason })),
        savedAtUtc: new Date().toISOString(), note: 'Exported automatically by DSV Security Operations. Guard names are self-reported.',
      };
      fs.writeFileSync(base + '.json', JSON.stringify(json, null, 2));
      let pdf: string | null = null;
      if (rt.pdf) { try { fs.writeFileSync(base + '.pdf', await rt.pdf(recordPrintHtml(rt.site, d, rt.env))); pdf = base + '.pdf'; } catch { /* JSON is still the complete record */ } }
      rt.db.prepare('INSERT INTO form_files (report_id, revision, pdf_path, json_path, saved_at_utc) VALUES (?,?,?,?,?) ON CONFLICT(report_id) DO UPDATE SET revision = excluded.revision, pdf_path = excluded.pdf_path, json_path = excluded.json_path, saved_at_utc = excluded.saved_at_utc')
        .run(t.id, t.revision, pdf, base + '.json', json.savedAtUtc);
      written++;
    }
    if (written) audit(rt.db, new Date().toISOString(), 'worker', 'form_files_saved', 'folder', folder, { written });
    return { folder, written, pending: Math.max(0, todo.length - written), error: null };
  } catch (e) {
    return { folder, written, pending: Math.max(0, todo.length - written), error: (e as Error).message };
  }
}
