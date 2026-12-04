import { logoBlock } from './brand';
import { DateTime } from 'luxon';
import { checkByKey } from './form-schema';
import type { Highlight, ReportFacts, ReportSnapshot } from './report';
import { shiftLabel } from './report';
import { SLOT_STATUS_LABEL } from './types';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function fmtLocal(utc: string | null | undefined, zone: string, fmt = 'EEE MMM d, HH:mm'): string {
  if (!utc) return '—';
  const d = DateTime.fromISO(utc, { zone: 'utc' }).setZone(zone);
  return d.isValid ? `${d.toFormat(fmt)} ${d.offsetNameShort}` : '—';
}
export function fmtDate(d: string): string {
  const x = DateTime.fromISO(d, { zone: 'utc' });
  return x.isValid ? x.toFormat('EEE MMM d, yyyy') : d;
}

/** Link builder: in-app links by default; SharePoint item URLs when published there. */
export type LinkFn = (kind: 'report' | 'slot' | 'exception' | 'briefing', id: string) => string;
export const inAppLinks: LinkFn = (kind, id) => `#/${kind}/${encodeURIComponent(id)}`;

/**
 * One-page US Letter briefing. Order: identification, highlights, coverage, exceptions,
 * patterns. Overflow is summarized with a link to the detail view.
 */
export function renderBriefingHtml(snap: ReportSnapshot, facts: ReportFacts, highlights: Highlight[], meta: { revision: number; generatedAtUtc: string; state: string; mode: string; modelLabel?: string; fallbackReason?: string }, link: LinkFn = inAppLinks): string {
  const z = snap.timeZone;
  const c = facts.coverage;
  const a = (kind: Parameters<LinkFn>[0], id: string, label = id) => `<a href="${esc(link(kind, id))}">${esc(label)}</a>`;
  const badge = facts.identification.completeness === 'complete' ? 'Complete' : facts.identification.completeness === 'in_progress' ? 'In progress' : 'Incomplete';
  const stateLabel = meta.state === 'published' ? 'Published' : meta.state === 'published_stale' ? 'Published with STALE DATA (manager-approved)' : meta.state === 'degraded_draft' ? 'DEGRADED DRAFT — not published (stale sync)' : meta.state === 'live' ? 'LIVE SNAPSHOT — updates automatically; not the final weekly report' : 'Preview';
  const MAX_EXC = 6;
  const shown = facts.exceptions.slice(0, MAX_EXC);
  const hidden = facts.exceptions.length - shown.length;
  const slotLine = (xs: typeof c.missingSlots, max = 6) => xs.length ? xs.slice(0, max).map((x) => `${a('slot', x.slotKey, x.displayId)} <span class="muted">${esc(shiftLabel(x.shiftType))}, ${esc(fmtDate(x.serviceDate))}</span>`).join('; ') + (xs.length > max ? ` and ${xs.length - max} more` : '') : '<span class="muted">none</span>';

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(snap.summaryId)} rev ${meta.revision}</title>
<style>
@page { size: Letter; margin: 0.45in; }
* { box-sizing: border-box; }
body { font: 10.5px/1.35 "Segoe UI", -apple-system, Helvetica, Arial, sans-serif; color: #111; margin: 0; }
.page { max-width: 7.6in; margin: 0 auto; }
h1 { font-size: 16px; margin: 0; letter-spacing: .2px; }
h2 { font-size: 11.5px; text-transform: uppercase; letter-spacing: .6px; color: #0B2967; border-bottom: 2px solid #0B2967; padding-bottom: 2px; margin: 10px 0 5px; }
.wordmark { font-weight: 800; color: #0B2967; letter-spacing: 1px; }
.hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; border-bottom: 1px solid #999; padding-bottom: 6px; }
.meta { font-size: 9.5px; color: #333; text-align: right; }
.pill { display: inline-block; border: 1px solid #333; border-radius: 3px; padding: 0 4px; font-size: 9px; font-weight: 700; }
.warn { background: #fff3cd; border: 1px solid #b58900; padding: 4px 6px; margin: 6px 0; font-weight: 600; }
ul.hl { margin: 0; padding-left: 16px; } ul.hl li { margin: 2px 0; font-size: 11px; }
table { border-collapse: collapse; width: 100%; } th, td { border-bottom: 1px solid #ddd; padding: 2px 4px; text-align: left; vertical-align: top; }
th { font-size: 9px; text-transform: uppercase; color: #444; }
.kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; margin-bottom: 4px; }
.kpi { border: 1px solid #ccc; padding: 3px 5px; } .kpi b { display: block; font-size: 15px; } .kpi span { font-size: 9px; color: #333; }
.muted { color: #555; } a { color: #0B2967; }
.sev-urgent { font-weight: 800; } .foot { margin-top: 8px; font-size: 8.5px; color: #555; border-top: 1px solid #ccc; padding-top: 3px; }
</style></head><body><div class="page">
<div class="hdr"><div style="display:flex;align-items:center;gap:6px">${logoBlock('blue', 64)}<div><div class="wordmark">SECURITY OPERATIONS</div><h1>${snap.cadence === 'weekly' ? 'Weekly security shift briefing' : 'Daily executive snapshot'}</h1>
<div>${esc(snap.siteName)} · ${snap.cadence === 'weekly' ? 'Week' : 'Day'} ${esc(fmtDate(snap.periodStart))}${snap.cadence === 'weekly' ? ` – ${esc(fmtDate(snap.periodEnd))}` : ''}</div></div></div>
<div class="meta"><div><b>${esc(snap.summaryId)}</b> · revision ${meta.revision} · <span class="pill">${esc(badge)}</span></div>
<div>Generated ${esc(fmtLocal(meta.generatedAtUtc, z))} · data cutoff ${esc(fmtLocal(snap.cutoffUtc, z))}</div>
<div>${snap.sync.source === 'forms-import' ? 'Responses imported through' : 'Last sync'} ${esc(fmtLocal(snap.sync.lastSuccessUtc, z))}${snap.sync.source === 'forms-import' ? '' : ` (${esc(snap.sync.source)})`} · ${esc(stateLabel)}</div>
<div>${snap.environment === 'demo' ? '<b>SYNTHETIC DEMO DATA</b> · ' : ''}Summary: ${esc(meta.mode === 'ollama' ? `local model ${meta.modelLabel ?? ''}` : 'deterministic template')}</div></div></div>
${snap.sync.stale ? `<div class="warn">${snap.sync.lastSuccessUtc ? `Input may be out of date — last successful sync ${esc(fmtLocal(snap.sync.lastSuccessUtc, z))}.` : 'No responses have been imported yet.'} Unknown shifts are shown as such.</div>` : ''}
${snap.exampleRoster ? '<div class="muted" style="margin-top:3px">Roster clock times are configured EXAMPLES pending DSV confirmation.</div>' : ''}

<h2>Executive highlights</h2>
<ul class="hl">${highlights.map((h) => `<li>${esc(h.text)}${h.refs.length ? ` <span class="muted">[${h.refs.slice(0, 4).map((r) => a(r.includes('-EX-') ? 'exception' : 'report', r, r)).join(', ')}${h.refs.length > 4 ? ', …' : ''}]</span>` : ''}</li>`).join('')}</ul>

<h2>Coverage — ${c.accepted} of ${c.expected} expected shifts accepted</h2>
<div class="kpis">
<div class="kpi"><b>${c.expected}</b><span>Expected (scheduled)</span></div>
<div class="kpi"><b>${c.onTime}</b><span>On time</span></div>
<div class="kpi"><b>${c.late}</b><span>Late received</span></div>
<div class="kpi"><b>${c.missing}</b><span>Missing</span></div>
<div class="kpi"><b>${c.validationIssue + c.duplicateReview}</b><span>Under review (validation ${c.validationIssue} / duplicate ${c.duplicateReview})</span></div>
<div class="kpi"><b>${c.pending}</b><span>Pending (not yet due)</span></div>
</div>
<table><tbody>
<tr><th>Missing</th><td>${slotLine(c.missingSlots)}</td></tr>
<tr><th>Late</th><td>${slotLine(c.lateSlots)}</td></tr>
<tr><th>Under review</th><td>${slotLine(c.reviewSlots)}</td></tr>
<tr><th>Incomplete inspection</th><td>${c.incompleteInspectionSlots.length ? c.incompleteInspectionSlots.map((x) => a('report', x.canonicalDisplayId ?? x.displayId)).join('; ') + ' <span class="muted">— received checklist counted; a check was marked Not checked</span>' : '<span class="muted">none</span>'}</td></tr>
<tr><th>Inputs</th><td>${c.receivedInputs} start-of-shift input(s) received for ${c.expected} shifts${c.unassignedInputs ? `; ${c.unassignedInputs} not matched to a shift` : ''}${c.cancelled ? `; ${c.cancelled} shift(s) cancelled by roster override` : ''}. Updates and transport retries are not counted.</td></tr>
</tbody></table>

<h2>Exceptions and follow-up — ${facts.exceptionCounts.open} open, ${facts.exceptionCounts.resolved} resolved</h2>
${shown.length ? `<table><thead><tr><th>Priority</th><th>Issue</th><th>Status</th><th>Owner / due</th><th>Shifts</th><th>Next follow-up</th></tr></thead><tbody>
${shown.map((e) => `<tr><td class="sev-${e.severity}">${esc(e.severity.toUpperCase())}${e.urgent ? ' · alert ' + esc(e.notificationState ?? 'n/a') : ''}</td>
<td>${a('exception', e.displayId)} ${esc(e.title)}${e.carriedOver ? ' <span class="muted">(carried over)</span>' : ''}</td>
<td>${esc(e.status.replace('_', ' '))}</td><td>${esc(e.owner ?? 'unassigned')}${e.dueDate ? ' / ' + esc(e.dueDate) : ''}</td>
<td>${e.occurrencesInPeriod.map((o) => a('report', o.displayId)).join(', ') || '—'}</td>
<td>${esc(e.status === 'resolved' ? 'none' : e.status === 'open' ? 'Acknowledge and assign' : e.owner ? 'Confirm progress with owner' : 'Assign an owner')}</td></tr>`).join('')}
</tbody></table>${hidden > 0 ? `<div class="muted">${hidden} lower-priority item(s) not shown — ${a('briefing', snap.summaryId, 'see full exception list')}.</div>` : ''}` : '<div class="muted">No security exceptions or review items for this period.</div>'}

<h2>Patterns and comparison</h2>
${facts.patterns.length ? `<ul class="hl">${facts.patterns.map((p) => `<li>${esc(p.label)}. ${esc(p.note)} <span class="muted">[${p.refs.slice(0, 5).map((r) => a(r.includes('-EX-') ? 'exception' : 'report', r)).join(', ')}]</span></li>`).join('')}</ul>` : '<div class="muted">No repeated check, skip, late or missing pattern (a pattern needs at least two observations).</div>'}
${facts.comparison ? `<table style="margin-top:4px"><thead><tr><th>Compared with ${esc(facts.comparison.priorSummaryId)}</th><th>Prior</th><th>This period</th></tr></thead><tbody>${facts.comparison.lines.map((l) => `<tr><td>${esc(l.label)}</td><td>${l.prior}</td><td>${l.current}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">No prior published period available for comparison.</div>'}

<div class="foot">Source snapshot: ${snap.reports.length} reports, ${snap.slots.length} scheduled slots, ${snap.exceptions.length} exception cases · roster ${esc(snap.rosterVersions.join(','))} · rules ${esc(snap.rulesVersion)} · form ${esc(snap.formSchemaVersion)} · config ${esc(snap.configVersion)} · times ${esc(z)}${meta.fallbackReason ? ` · AI fallback: ${esc(meta.fallbackReason)}` : ''}. Internal — DSV restricted.</div>
</div></body></html>`;
}

/** Spreadsheet-safe CSV: quotes every field and neutralises formula prefixes in untrusted text. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  return '﻿' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const checkLabel = (k: string) => checkByKey(k)?.label ?? k;
export const slotStatusLabel = (s: string) => (SLOT_STATUS_LABEL as Record<string, string>)[s] ?? s;
