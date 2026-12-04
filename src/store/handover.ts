/**
 * Morning handover: what happened while the day supervisor was away. Built once a day at the handover
 * time (default 06:00 site time) from the forms received since the previous handover: each shift's
 * deficiencies with the guard's own words, checks not done, comments, what is still open, and what was
 * closed. Deterministic (no AI), so every line traces back to a record.
 */
import { DateTime } from 'luxon';
import type { SiteConfig } from '../core/config';
import { SHIFT_TYPES } from '../core/form-schema';
import { checkLabel, esc, fmtLocal } from '../core/render';
import { logoBlock } from '../core/brand';
import type { DB } from './db';
import { getJson, setJson } from './state';

type Row = Record<string, any>;
const shiftName = (c: string | null) => SHIFT_TYPES.find((s) => s.code === c)?.label ?? 'Unknown shift';

/** "key: text" lines (one per check) → map. */
export function detailsByCheck(details: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of String(details ?? '').split('\n')) { const m = /^([a-z_]+):\s*(.*)$/.exec(line.trim()); if (m) out[m[1]] = m[2]; }
  return out;
}

export type ShiftLine = { id: string; displayId: string; shift: string; shiftDate: string | null; guard: string; submittedUtc: string; kind: string;
  deficiencies: { check: string; text: string; urgent: boolean }[]; notDone: { check: string; why: string }[]; comments: string | null; action: string | null; told: string | null; update: string | null };
export type Handover = {
  date: string; cutoffUtc: string; sinceUtc: string; builtUtc: string;
  counts: { forms: number; deficiencies: number; urgent: number; open: number; closed: number; missing: number };
  shifts: ShiftLine[];
  open: { displayId: string; title: string; urgent: boolean; since: string; owner: string | null; acknowledged: boolean; detail: string | null }[];
  closed: { displayId: string; title: string; resolvedUtc: string; by: string | null; note: string | null }[];
  missing: string[];
  html: string;
};

export function buildHandover(db: DB, cfg: SiteConfig, o: { date: string; sinceUtc: string; cutoffUtc: string; builtUtc: string; env: 'demo' | 'dsv' }): Handover {
  const z = cfg.timeZone;
  const reports = db.prepare(`SELECT r.*, i.responder_name guard FROM shift_reports r JOIN intake_records i ON i.id = r.intake_id
    WHERE r.received_at_utc > ? AND r.received_at_utc <= ? AND r.kind IN ('start_checklist','shift_update') ORDER BY r.submitted_at_utc`).all(o.sinceUtc, o.cutoffUtc) as Row[];
  const shifts: ShiftLine[] = reports.map((r) => {
    const n = JSON.parse(r.normalized_json);
    const det = detailsByCheck(n.discrepancy?.details);
    const why = detailsByCheck(n.naReasons);
    const urgentKeys = new Set((db.prepare("SELECT DISTINCT e.check_key k FROM exceptions e JOIN exception_occurrences x ON x.exception_id = e.id WHERE x.report_id = ? AND e.urgent = 1").all(r.id) as Row[]).map((x) => x.k));
    return {
      id: r.id, displayId: r.display_id, shift: shiftName(r.shift_type), shiftDate: r.shift_start_date, guard: r.guard ?? r.responder_name ?? 'unknown', submittedUtc: r.submitted_at_utc, kind: r.kind,
      deficiencies: (n.checks ?? []).filter((c: any) => c.status === 'issue_found').map((c: any) => ({ check: checkLabel(c.key), text: det[c.key] ?? 'no details given', urgent: urgentKeys.has(c.key) })),
      notDone: (n.checks ?? []).filter((c: any) => c.status === 'not_applicable' || c.status === 'not_checked').map((c: any) => ({ check: checkLabel(c.key), why: why[c.key] ?? '' })),
      comments: n.checkNotes ?? null, action: n.discrepancy?.immediateAction && n.discrepancy.immediateAction !== 'none yet' ? n.discrepancy.immediateAction : null,
      told: n.discrepancy?.managementNotified ?? null, update: n.update?.text ?? null,
    };
  });
  const open = (db.prepare("SELECT e.*, r.normalized_json nj FROM exceptions e LEFT JOIN shift_reports r ON r.id = e.first_report_id WHERE e.status != 'resolved' AND e.kind IN ('security','review') ORDER BY e.urgent DESC, e.first_seen_utc").all() as Row[])
    .map((e) => ({ displayId: e.display_id, title: e.title, urgent: !!e.urgent, since: e.first_seen_utc, owner: e.owner ?? null, acknowledged: !!e.acknowledged_at_utc, detail: e.check_key && e.nj ? detailsByCheck(JSON.parse(e.nj).discrepancy?.details)[e.check_key] ?? null : null }));
  const closed = (db.prepare("SELECT * FROM exceptions WHERE resolved_at_utc > ? AND resolved_at_utc <= ? ORDER BY resolved_at_utc").all(o.sinceUtc, o.cutoffUtc) as Row[])
    .map((e) => ({ displayId: e.display_id, title: e.title, resolvedUtc: e.resolved_at_utc, by: e.resolved_by ?? null, note: e.resolution_note ?? null }));
  const missing = (db.prepare("SELECT title FROM exceptions WHERE kind = 'coverage' AND first_seen_utc > ? AND first_seen_utc <= ? ORDER BY first_seen_utc").all(o.sinceUtc, o.cutoffUtc) as Row[]).map((e) => String(e.title));
  const counts = { forms: shifts.filter((s) => s.kind === 'start_checklist').length, deficiencies: shifts.reduce((n, s) => n + s.deficiencies.length, 0), urgent: shifts.reduce((n, s) => n + s.deficiencies.filter((d) => d.urgent).length, 0), open: open.length, closed: closed.length, missing: missing.length };
  const h: Omit<Handover, 'html'> = { date: o.date, cutoffUtc: o.cutoffUtc, sinceUtc: o.sinceUtc, builtUtc: o.builtUtc, counts, shifts, open, closed, missing };
  return { ...h, html: handoverHtml(h, cfg, o.env) };
}

function handoverHtml(h: Omit<Handover, 'html'>, cfg: SiteConfig, env: 'demo' | 'dsv'): string {
  const z = cfg.timeZone, t = (u: string) => fmtLocal(u, z, 'EEE MMM d, HH:mm');
  const c = h.counts;
  const glance = [
    `${c.forms} end-of-shift form(s)`,
    c.deficiencies ? `<b>${c.deficiencies} deficienc${c.deficiencies === 1 ? 'y' : 'ies'}</b>${c.urgent ? ` (<b class="u">${c.urgent} urgent</b>)` : ''}` : 'no deficiencies',
    c.missing ? `<b class="u">${c.missing} missing form(s)</b>` : 'no missing forms',
    `${c.open} open follow-up item(s)`, `${c.closed} closed`,
  ].join(' · ');
  const shift = (s: ShiftLine) => `<div class="shift"><h3>${esc(s.kind === 'shift_update' ? 'Note added' : s.shift)}${s.shiftDate ? ` · ${esc(DateTime.fromISO(s.shiftDate).toFormat('ccc LLL d'))}` : ''} <span class="m">— ${esc(s.guard)} · submitted ${esc(t(s.submittedUtc))} · ${esc(s.displayId)}</span></h3>
${s.update ? `<p>${esc(s.update)}</p>` : ''}
${s.deficiencies.length ? `<ul>${s.deficiencies.map((d) => `<li>${d.urgent ? '<b class="u">URGENT</b> ' : ''}<b>${esc(d.check)}</b>: “${esc(d.text)}”</li>`).join('')}</ul>${s.action ? `<p class="m">Done so far: “${esc(s.action)}”${s.told ? ` · supervisor told: ${esc(s.told)}` : ''}</p>` : s.told ? `<p class="m">Supervisor told: ${esc(s.told)}</p>` : ''}` : s.kind === 'start_checklist' ? '<p>All checks done were good.</p>' : ''}
${s.notDone.length ? `<p class="m">Not done this shift: ${s.notDone.map((n) => esc(n.check) + (n.why ? ` (“${esc(n.why)}”)` : '')).join('; ')}</p>` : ''}
${s.comments ? `<p>Comments: “${esc(s.comments)}”</p>` : ''}</div>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>Morning handover ${esc(h.date)}</title>
<style>@page{size:Letter;margin:.5in}body{font:12px/1.45 "Segoe UI",Helvetica,Arial,sans-serif;color:#111;max-width:760px;margin:0 auto;padding:8px}h1{font-size:18px;margin:6px 0 2px;color:#002664}h2{font-size:14px;color:#002664;border-bottom:2px solid #002664;margin:14px 0 6px}h3{font-size:13px;margin:8px 0 2px}.m{color:#555;font-weight:400}.u{color:#a40000}.glance{background:#eef2f8;padding:8px;border-radius:4px}.shift{border-left:3px solid #c9ced6;padding-left:8px;margin-bottom:8px}ul{margin:2px 0;padding-left:18px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:3px 4px;text-align:left;vertical-align:top}</style></head><body>
${logoBlock('blue', 90)}
<h1>Morning handover — ${esc(DateTime.fromISO(h.date).toFormat('cccc, LLLL d, yyyy'))}</h1>
<div class="m">${esc(cfg.displayName)} · forms received ${esc(t(h.sinceUtc))} to ${esc(t(h.cutoffUtc))}${env === 'demo' ? ' · <b>DEMO DATA</b>' : ''}</div>
<p class="glance">${glance}</p>
<h2>Shift by shift</h2>${h.shifts.length ? h.shifts.map(shift).join('') : '<p>No forms were received in this period.</p>'}
${h.missing.length ? `<h2>Missing forms</h2><ul>${h.missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
<h2>Still open — needs follow-up</h2>${h.open.length ? `<table><tr><th>Item</th><th>Reported</th><th>Status</th></tr>${h.open.map((e) => `<tr><td>${e.urgent ? '<b class="u">URGENT</b> ' : ''}${esc(e.title)}${e.detail ? `<div class="m">“${esc(e.detail)}”</div>` : ''}<div class="m">${esc(e.displayId)}</div></td><td>${esc(t(e.since))}</td><td>${e.acknowledged ? 'acknowledged' : 'not yet acknowledged'}${e.owner ? `<br>owner: ${esc(e.owner)}` : '<br>no owner'}</td></tr>`).join('')}</table>` : '<p>Nothing open.</p>'}
${h.closed.length ? `<h2>Closed since the last handover</h2><ul>${h.closed.map((e) => `<li><b>${esc(e.title)}</b> (${esc(e.displayId)}) — closed ${esc(t(e.resolvedUtc))}${e.by ? ` by ${esc(e.by)}` : ''}${e.note ? `: “${esc(e.note)}”` : ''}</li>`).join('')}</ul>` : ''}
<p class="m">Built ${esc(t(h.builtUtc))} from the shift records, without AI. Guard names are self-reported.</p>
</body></html>`;
}

export type HandoverRecord = Omit<Handover, 'html'> & { html: string };
const KEY = 'handover:latest';
export const getHandover = (db: DB) => getJson<HandoverRecord | null>(db, 'worker_state', KEY, null);

/** The scheduled handover time for `date` (site time) as UTC ISO. */
export const handoverUtc = (cfg: SiteConfig, date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: cfg.timeZone }).toUTC().toISO()!;

/**
 * Builds today's handover once its time has passed (also catching up if the computer was off at that
 * time). Returns the new handover, or null if today's already exists or it is not time yet.
 */
export function maybeBuildHandover(db: DB, cfg: SiteConfig, o: { nowUtc: string; time: string; env: 'demo' | 'dsv' }): Handover | null {
  const today = DateTime.fromISO(o.nowUtc).setZone(cfg.timeZone).toISODate()!;
  const cutoff = handoverUtc(cfg, today, o.time);
  if (o.nowUtc < cutoff) return null;
  const prev = getHandover(db);
  if (prev && prev.date >= today) return null;
  const since = prev && prev.cutoffUtc < cutoff ? prev.cutoffUtc : handoverUtc(cfg, DateTime.fromISO(today).minus({ days: 1 }).toISODate()!, o.time);
  const h = buildHandover(db, cfg, { date: today, sinceUtc: since, cutoffUtc: cutoff, builtUtc: o.nowUtc, env: o.env });
  setJson(db, 'worker_state', KEY, h);
  db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(o.nowUtc, 'worker', 'handover_built', 'handover', today, JSON.stringify(h.counts));
  return h;
}
