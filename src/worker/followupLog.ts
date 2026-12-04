/**
 * Follow-up log in the audit folder: every problem a guard reported, from the form that reported it to
 * the note that closed it (who, when, what was done), with every step in between. This is the
 * "show us the loop was closed" record for an audit. Rewritten whenever any item changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { esc, fmtLocal, toCsv } from '../core/render';
import { detailsByCheck } from '../store/handover';
import { getJson, setJson } from '../store/state';
import { formsFolder } from './formFiles';
import type { Runtime } from './runtime';

type Row = Record<string, any>;
const ACTION: Record<string, string> = { detected: 'Reported on the form', repeat_occurrence: 'Reported again', acknowledge: 'Acknowledged', assign: 'Owner assigned', progress: 'Progress note', resolve: 'Closed', reopen: 'Reopened' };
const STATUS: Record<string, string> = { open: 'Open', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Closed' };

export async function writeFollowupLog(rt: Runtime, nowUtc: string): Promise<{ written: boolean; file: string | null }> {
  const folder = formsFolder(rt);
  if (!folder) return { written: false, file: null };
  const items = rt.db.prepare(`SELECT e.*, r.display_id report, r.normalized_json nj, r.shift_start_date, i.responder_name guard FROM exceptions e
    LEFT JOIN shift_reports r ON r.id = e.first_report_id LEFT JOIN intake_records i ON i.id = r.intake_id
    WHERE e.kind IN ('security','review') ORDER BY e.first_seen_utc`).all() as Row[];
  const events = rt.db.prepare("SELECT exception_id, at_utc, actor, action, note FROM exception_events ORDER BY id").all() as Row[];
  const stamp = `${items.length}|${events.length}|${items.reduce((m, e) => (e.updated_at_utc > m ? e.updated_at_utc : m), '')}`;
  const file = path.join(folder, 'Follow-up log');
  if (getJson<string | null>(rt.db, 'worker_state', 'followup_log_stamp', null) === stamp && fs.existsSync(file + '.html')) return { written: false, file: file + '.html' };
  const z = rt.site.timeZone, t = (u: string | null) => (u ? fmtLocal(u, z, 'yyyy-MM-dd HH:mm') : '');
  const byExc = new Map<string, Row[]>();
  for (const ev of events) (byExc.get(ev.exception_id) ?? byExc.set(ev.exception_id, []).get(ev.exception_id)!).push(ev);
  const detail = (e: Row) => (e.check_key && e.nj ? detailsByCheck(JSON.parse(e.nj).discrepancy?.details)[e.check_key] ?? '' : '');
  const days = (e: Row) => Math.max(0, Math.round((Date.parse(e.resolved_at_utc ?? nowUtc) - Date.parse(e.first_seen_utc)) / 86_400_000));
  const open = items.filter((e) => e.status !== 'resolved').length;

  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file + '.csv', toCsv(
    ['Item', 'Problem', 'Guard\'s words', 'Urgent', 'Reported', 'Form', 'Guard', 'Status', 'Owner', 'Acknowledged', 'Closed', 'Closed by', 'How it was closed', 'Evidence', 'Days open'],
    items.map((e) => [e.display_id, e.title, detail(e), e.urgent ? 'yes' : 'no', t(e.first_seen_utc), e.report ?? '', e.guard ?? '', STATUS[e.status] ?? e.status, e.owner ?? '', t(e.acknowledged_at_utc), t(e.resolved_at_utc), e.resolved_by ?? '', e.resolution_note ?? '', e.resolution_evidence ?? '', days(e)]),
  ));
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Follow-up log</title>
<style>@page{size:Letter;margin:.5in}body{font:11px/1.4 "Segoe UI",Helvetica,Arial,sans-serif;color:#111}h1{font-size:17px;color:#002664;margin:0}.m{color:#555}.item{border:1px solid #ccd;border-radius:4px;padding:6px 8px;margin:8px 0;page-break-inside:avoid}.item h3{margin:0;font-size:12px}.open{border-left:4px solid #a40000}.closed{border-left:4px solid #1a7f37}table{border-collapse:collapse;width:100%;margin-top:4px}td{border-top:1px solid #eee;padding:2px 4px;vertical-align:top}td:first-child{white-space:nowrap;width:110px}</style></head><body>
<h1>Follow-up log — ${esc(rt.site.displayName)}</h1>
<p class="m">Every problem reported on the shift forms and how it was closed. ${items.length} item(s): ${open} open, ${items.length - open} closed. Updated ${esc(t(nowUtc))}. Times are ${esc(z)}. Guard names are self-reported.</p>
${items.map((e) => `<div class="item ${e.status === 'resolved' ? 'closed' : 'open'}"><h3>${e.urgent ? 'URGENT · ' : ''}${esc(e.title)} <span class="m">— ${esc(e.display_id)} · ${esc(STATUS[e.status] ?? e.status)} · ${days(e)} day(s)${e.status === 'resolved' ? ' to close' : ' open'}</span></h3>
${detail(e) ? `<div>Guard's words: “${esc(detail(e))}”</div>` : ''}<div class="m">From form ${esc(e.report ?? '—')}${e.guard ? ` by ${esc(e.guard)}` : ''}${e.owner ? ` · owner ${esc(e.owner)}` : ''}</div>
<table>${(byExc.get(e.id) ?? []).map((ev) => `<tr><td>${esc(t(ev.action === 'detected' ? e.first_seen_utc : ev.at_utc))}</td><td><b>${esc(ACTION[ev.action] ?? ev.action)}</b>${ev.actor && !String(ev.actor).startsWith('system') ? ` by ${esc(ev.actor)}` : ''}${ev.note && ev.action !== 'detected' ? ` — ${esc(ev.note)}` : ''}</td></tr>`).join('')}</table>
${e.status !== 'resolved' ? '<div class="m"><b>Not closed yet.</b></div>' : ''}</div>`).join('') || '<p>No problems reported yet.</p>'}
</body></html>`;
  fs.writeFileSync(file + '.html', html);
  if (rt.pdf) { try { fs.writeFileSync(file + '.pdf', await rt.pdf(html)); } catch { /* html + csv are complete */ } }
  setJson(rt.db, 'worker_state', 'followup_log_stamp', stamp);
  return { written: true, file: file + '.html' };
}
