import { logoBlock } from './brand';
import { DateTime } from 'luxon';
import { checkByKey } from './form-schema';
import type { Highlight, ReportFacts, ReportSnapshot } from './report';
import { shiftLabel } from './report';
import { SLOT_STATUS_LABEL } from './types';
import { BRIEF_LABEL, COVERAGE_LABEL } from './labels';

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

/** Same names as the app's tabs: Today / Week to date / Final weekly. */
export const briefingTitle = (cadence: string, state: string) => (cadence === 'daily' ? (state === 'live' ? 'Today' : 'Daily') : state === 'live' || state === 'preview' ? 'Week to date' : 'Final weekly');

/** Link builder: in-app links by default; SharePoint item URLs when published there. */
export type LinkFn = (kind: 'report' | 'slot' | 'exception' | 'briefing', id: string) => string;
export const inAppLinks: LinkFn = (kind, id) => `#/${kind === 'briefing' ? 'summary' : kind === 'report' ? 'ref' : kind}/${encodeURIComponent(id)}`;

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
  const MAX_ROWS = 5;
  const brief = facts.brief;
  const att = brief.sections.attention, chg = brief.sections.changed;
  const refKind = (r: string): Parameters<LinkFn>[0] => (r.includes('-EX-') ? 'exception' : 'report');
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
ul.hl { margin: 0; padding-left: 16px; } ul.hl li { margin: 2px 0; font-size: 10.5px; }
.brief { border: 2px solid #0B2967; border-radius: 4px; padding: 6px 9px; margin: 8px 0 4px; background: #f4f7fc; }
.brief-h { font-size: 10px; text-transform: uppercase; letter-spacing: .6px; color: #0B2967; font-weight: 700; margin-bottom: 3px; }
.bl { font-size: 12.5px; line-height: 1.4; margin: 4px 0; } .bl b { color: #0B2967; } .refs { font-size: 9.5px; color: #555; }
.next { margin-top: 3px; font-weight: 600; }
table { border-collapse: collapse; width: 100%; } th, td { border-bottom: 1px solid #ddd; padding: 2px 4px; text-align: left; vertical-align: top; }
th { font-size: 9px; text-transform: uppercase; color: #444; }
.kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; margin-bottom: 4px; }
.kpi { border: 1px solid #ccc; padding: 3px 5px; } .kpi b { display: block; font-size: 15px; } .kpi span { font-size: 9px; color: #333; }
.muted { color: #555; } a { color: #0B2967; }
.sev-urgent { font-weight: 800; } .foot { margin-top: 8px; font-size: 8.5px; color: #555; border-top: 1px solid #ccc; padding-top: 3px; }
</style></head><body><div class="page">
<div class="hdr"><div style="display:flex;align-items:center;gap:6px">${logoBlock('blue', 64)}<div><div class="wordmark">SECURITY OPERATIONS</div><h1>${esc(briefingTitle(snap.cadence, meta.state))} — security shift briefing</h1>
<div>${esc(snap.siteName)} · ${snap.cadence === 'weekly' ? 'Week' : 'Day'} ${esc(fmtDate(snap.periodStart))}${snap.cadence === 'weekly' ? ` – ${esc(fmtDate(snap.periodEnd))}` : ''}</div></div></div>
<div class="meta"><div><b>${esc(snap.summaryId)}</b> · revision ${meta.revision} · <span class="pill">${esc(badge)}</span></div>
<div>Generated ${esc(fmtLocal(meta.generatedAtUtc, z))} · data cutoff ${esc(fmtLocal(snap.cutoffUtc, z))}</div>
<div>${snap.sync.source === 'forms-import' ? 'Responses imported through' : 'Last sync'} ${esc(fmtLocal(snap.sync.lastSuccessUtc, z))}${snap.sync.source === 'forms-import' ? '' : ` (${esc(snap.sync.source)})`} · ${esc(stateLabel)}</div>
<div>${snap.environment === 'demo' ? '<b>SYNTHETIC DEMO DATA</b> · ' : ''}Summary: ${esc(meta.mode === 'ollama' ? `local model ${meta.modelLabel ?? ''}` : 'deterministic template')}</div></div></div>
${snap.sync.stale ? `<div class="warn">${snap.sync.lastSuccessUtc ? `Input may be out of date — last successful sync ${esc(fmtLocal(snap.sync.lastSuccessUtc, z))}.` : 'No responses have been imported yet.'} Unknown shifts are shown as such.</div>` : ''}
${snap.exampleRoster ? '<div class="muted" style="margin-top:3px">Roster clock times are configured EXAMPLES pending DSV confirmation.</div>' : ''}

<div class="brief">
<div class="brief-h">One-minute briefing${meta.mode === 'ollama' ? '' : ''}</div>
${highlights.map((h) => `<div class="bl"><b>${esc(h.label ?? '')}</b> ${esc(h.text)}${h.refs.length ? ` <span class="refs">[${h.refs.slice(0, 4).map((r) => a(refKind(r), r, r)).join(', ')}${h.refs.length > 4 ? ', …' : ''}]</span>` : ''}</div>`).join('')}
</div>

<h2>${esc(BRIEF_LABEL.attention)} — ${att.items.length ? `${att.items.length} unresolved` : 'nothing unresolved'}</h2>
${att.items.length ? `<table><thead><tr><th>Issue</th><th>Reported</th><th>Status</th><th>Owner</th><th>Shift records</th></tr></thead><tbody>
${att.items.slice(0, MAX_ROWS).map((i) => `<tr><td class="${i.urgent ? 'sev-urgent' : ''}">${i.displayId ? a('exception', i.displayId) + ' ' : ''}${esc(i.text)}</td><td>${esc(i.when ?? '')}</td><td>${esc(i.status ?? '')}</td><td>${esc(i.owner ?? 'not recorded')}</td><td>${i.refs.filter((r) => r !== i.displayId).slice(0, 3).map((r) => a('report', r)).join(', ') || '—'}</td></tr>`).join('')}
</tbody></table>${att.items.length > MAX_ROWS ? `<div class="muted">${att.items.length - MAX_ROWS} more — ${a('briefing', snap.summaryId, 'full list in the app')}.</div>` : ''}` : `<div class="muted">No unresolved problems in the ${brief.reportsCovered} report(s) received${brief.limitedByCoverage ? ' — but some shifts did not report, so this is not a complete picture' : ''}.</div>`}

<h2>${esc(BRIEF_LABEL.coverage)} — ${c.accepted + c.validationIssue + c.duplicateReview} of ${c.pending ? `${c.expected - c.pending} shifts due so far` : `${c.expected} expected shifts`} submitted</h2>
<div class="kpis">
<div class="kpi"><b>${c.expected}</b><span>${esc(COVERAGE_LABEL.expected)}</span></div>
<div class="kpi"><b>${c.accepted + c.validationIssue + c.duplicateReview}</b><span>${esc(COVERAGE_LABEL.submitted)}</span></div>
<div class="kpi"><b>${c.missing}</b><span>${esc(COVERAGE_LABEL.missing)}</span></div>
<div class="kpi"><b>${c.late}</b><span>${esc(COVERAGE_LABEL.late)}</span></div>
<div class="kpi"><b>${c.validationIssue + c.duplicateReview}</b><span>${esc(COVERAGE_LABEL.review)}</span></div>
<div class="kpi"><b>${c.pending}</b><span>${esc(COVERAGE_LABEL.due)}</span></div>
</div>
<table><tbody>
<tr><th>${esc(COVERAGE_LABEL.missing)}</th><td>${slotLine(c.missingSlots)}</td></tr>
${c.pendingSlots.length ? `<tr><th>${esc(COVERAGE_LABEL.due)}</th><td>${slotLine(c.pendingSlots, 4)}</td></tr>` : ''}
${c.lateSlots.length ? `<tr><th>${esc(COVERAGE_LABEL.late)}</th><td>${slotLine(c.lateSlots)}</td></tr>` : ''}
${c.reviewSlots.length ? `<tr><th>${esc(COVERAGE_LABEL.review)}</th><td>${slotLine(c.reviewSlots)}</td></tr>` : ''}
${c.incompleteInspectionSlots.length ? `<tr><th>Check not done</th><td>${c.incompleteInspectionSlots.map((x) => a('report', x.canonicalDisplayId ?? x.displayId)).join('; ')} <span class="muted">— report counted; a check was marked Not checked</span></td></tr>` : ''}
</tbody></table>

<h2>${esc(BRIEF_LABEL.changed)}</h2>
${chg.items.length ? `<ul class="hl">${chg.items.slice(0, MAX_ROWS).map((i) => `<li>${esc(i.text)} <span class="refs">[${i.refs.slice(0, 4).map((r) => a(refKind(r), r)).join(', ')}]</span></li>`).join('')}</ul>` : `<div class="muted">No new, recurring or resolved issues in this period.</div>`}
${facts.comparison ? `<table style="margin-top:4px"><thead><tr><th>Compared with ${esc(facts.comparison.priorSummaryId)}</th><th>Previous</th><th>This period</th></tr></thead><tbody>${facts.comparison.lines.map((l) => `<tr><td>${esc(l.label)}</td><td>${l.prior}</td><td>${l.current}</td></tr>`).join('')}</tbody></table>` : ''}
<div class="muted" style="margin-top:6px">Full detail — every shift record, issue history and the original submissions: ${a('briefing', snap.summaryId, `open ${snap.summaryId} in DSV Security Operations`)}.</div>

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
