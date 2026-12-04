import type { SiteConfig } from '../core/config';
import { CHECKS, SHIFT_TYPES } from '../core/form-schema';
import { checkLabel, esc, fmtLocal, slotStatusLabel, toCsv } from '../core/render';
import { addDays } from '../core/roster';
import type { NormalizedSubmission } from '../core/types';
import type { DB } from './db';
import { buildSnapshot } from './snapshot';

type Row = Record<string, any>;
const shiftName = (c: string | null) => SHIFT_TYPES.find((s) => s.code === c)?.label ?? c ?? '';

/** Audit scope for a service week (or day): every scheduled slot with its status and source record, plus all inputs. */
export function auditScopeCsv(db: DB, cfg: SiteConfig, fromDate: string, toDate: string, cutoffUtc: string, env: 'demo' | 'dsv'): string {
  const days = (Date.parse(toDate) - Date.parse(fromDate)) / 86400000 + 1;
  const rows: unknown[][] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, days >= 7 ? 7 : 1)) {
    const snap = buildSnapshot(db, cfg, days >= 7 ? 'weekly' : 'daily', d, cutoffUtc, env);
    for (const s of snap.slots) {
      const claim = s.claimantReportIds.map((id) => db.prepare('SELECT * FROM shift_reports WHERE id = ?').get(id) as Row);
      const rep = claim[0];
      const n = rep ? (JSON.parse(rep.normalized_json) as NormalizedSubmission) : null;
      rows.push([
        snap.summaryId, s.serviceDate, shiftName(s.shiftType), s.displayId, `${s.startLocal} ${cfg.timeZone}`, slotStatusLabel(s.status),
        claim.map((c) => c.display_id).join(' | '), rep?.revision ?? '', rep ? fmtLocal(rep.submitted_at_utc, cfg.timeZone, 'yyyy-MM-dd HH:mm') : '', rep?.responder_upn ?? '',
        ...CHECKS.map((c) => n?.checks.find((x) => x.key === c.key)?.status ?? ''), n?.hasIssueFlag ?? '', n?.discrepancy?.details ?? '', n?.discrepancy?.immediateAction ?? '', n?.discrepancy?.skippedExplanation ?? '', n?.checkNotes ?? '',
      ]);
    }
  }
  return toCsv(['briefing_period', 'service_date', 'shift', 'slot_id', 'scheduled_start_local', 'slot_status', 'source_report_ids', 'report_revision', 'submitted_local', 'responder', ...CHECKS.map((c) => `check:${c.key}`), 'issue_flag', 'issue_details', 'immediate_action', 'skipped_explanation', 'notes'], rows);
}

export function exceptionsCsv(db: DB, cfg: SiteConfig): string {
  const rows = db.prepare('SELECT * FROM exceptions ORDER BY first_seen_utc').all() as Row[];
  return toCsv(['exception_id', 'kind', 'category', 'check', 'severity', 'urgent', 'title', 'status', 'owner', 'due_date', 'first_seen_local', 'last_seen_local', 'acknowledged_by', 'acknowledged_local', 'resolved_by', 'resolved_local', 'resolution_note', 'occurrences'],
    rows.map((e) => [e.display_id, e.kind, e.category, e.check_key ?? '', e.severity, e.urgent ? 'yes' : 'no', e.title, e.status, e.owner ?? '', e.due_date ?? '', fmtLocal(e.first_seen_utc, cfg.timeZone, 'yyyy-MM-dd HH:mm'), fmtLocal(e.last_seen_utc, cfg.timeZone, 'yyyy-MM-dd HH:mm'), e.acknowledged_by ?? '', fmtLocal(e.acknowledged_at_utc, cfg.timeZone, 'yyyy-MM-dd HH:mm'), e.resolved_by ?? '', fmtLocal(e.resolved_at_utc, cfg.timeZone, 'yyyy-MM-dd HH:mm'), e.resolution_note ?? '',
      (db.prepare('SELECT COUNT(*) c FROM exception_occurrences WHERE exception_id = ?').get(e.id) as Row).c]));
}

export type RecordDetail = { report: Row; normalized: NormalizedSubmission; intake: Row; revisions: Row[]; children: Row[]; parent: Row | null; exceptions: Row[]; audit: Row[] };

export function recordDetail(db: DB, idOrDisplay: string): RecordDetail | null {
  const report = db.prepare('SELECT * FROM shift_reports WHERE id = ? OR upper(display_id) = upper(?)').get(idOrDisplay, idOrDisplay) as Row | undefined;
  if (!report) return null;
  return {
    report,
    normalized: JSON.parse(report.normalized_json),
    intake: db.prepare('SELECT * FROM intake_records WHERE id = ?').get(report.intake_id) as Row,
    revisions: db.prepare('SELECT * FROM report_revisions WHERE report_id = ? ORDER BY revision').all(report.id) as Row[],
    children: db.prepare('SELECT id, display_id, kind, status, submitted_at_utc, revision FROM shift_reports WHERE parent_report_id = ? ORDER BY submitted_at_utc').all(report.id) as Row[],
    parent: report.parent_report_id ? (db.prepare('SELECT id, display_id, kind FROM shift_reports WHERE id = ?').get(report.parent_report_id) as Row) : null,
    exceptions: db.prepare('SELECT DISTINCT e.* FROM exceptions e JOIN exception_occurrences o ON o.exception_id = e.id WHERE o.report_id = ?').all(report.id) as Row[],
    audit: db.prepare("SELECT * FROM audit_events WHERE entity_id IN (?, ?) ORDER BY id").all(report.id, report.intake_id) as Row[],
  };
}

const statusLabel: Record<string, string> = { good: 'Good', issue_found: 'Issue found', not_applicable: 'Not applicable', not_checked: 'Not checked' };

/** Print-friendly individual record (escapes all guard text). */
export function recordPrintHtml(cfg: SiteConfig, d: RecordDetail, env: 'demo' | 'dsv'): string {
  const r = d.report, n = d.normalized, z = cfg.timeZone;
  const row = (k: string, v: unknown) => `<tr><th>${esc(k)}</th><td>${esc(v ?? '—')}</td></tr>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(r.display_id)}</title>
<style>@page{size:Letter;margin:.5in}body{font:11px/1.4 "Segoe UI",Helvetica,Arial,sans-serif}h1{font-size:16px;margin:0}table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border-bottom:1px solid #ddd;padding:3px 5px;text-align:left;vertical-align:top}th{width:32%;color:#333}.w{font-weight:800;color:#002664;letter-spacing:1px}.pre{white-space:pre-wrap}</style></head><body>
<div class="w">DSV · SECURITY OPERATIONS</div><h1>${esc(r.display_id)} — ${esc(shiftName(r.shift_type))}</h1>
<div>${env === 'demo' ? '<b>SYNTHETIC DEMO RECORD — not an authenticated DSV submission.</b> ' : ''}Revision ${r.revision} · status ${esc(r.status)}${r.status_reason ? ' (' + esc(r.status_reason) + ')' : ''}</div>
<table>${row('Submission type', r.kind)}${row('Shift start date (guard)', r.shift_start_date)}${row('Service date / week', `${r.service_date ?? 'unassigned'} / week of ${r.week_start ?? '—'}`)}${row('Submitted', `${fmtLocal(r.submitted_at_utc, z, 'yyyy-MM-dd HH:mm')} (source: ${d.intake.submitted_at_source}; raw ${d.intake.submitted_at_raw})`)}${row('Received / ingested', `${fmtLocal(d.intake.received_at_utc, z, 'yyyy-MM-dd HH:mm')} / ${fmtLocal(d.intake.ingested_at_utc, z, 'yyyy-MM-dd HH:mm')}`)}${row('Timeliness', r.timeliness)}${row('Responder', `${r.responder_name ?? ''} <${r.responder_upn ?? 'unknown'}> (identity: ${d.intake.identity_source})`)}${row('Provider response', `${d.intake.transport} · form ${d.intake.form_id} · response ${d.intake.response_id} · schema ${d.intake.schema_version} · deliveries ${d.intake.delivery_count}`)}${row('Attestation', `${n.attestation.confirmed ? 'Confirmed' : 'NOT confirmed'} (${n.attestation.version}): ${n.attestation.text}`)}</table>
${n.checks.length ? `<h3>Start-of-shift checks</h3><table>${n.checks.map((c) => row(checkLabel(c.key), statusLabel[c.status ?? ''] ?? 'No answer')).join('')}</table>` : ''}
${n.discrepancy ? `<h3>Discrepancy</h3><table>${row('Issue flag answered', n.hasIssueFlag)}${row('Affected (guard)', n.discrepancy.affectedChecks.join(', '))}${row('Affected (derived from statuses)', n.discrepancy.derivedAffectedChecks.join(', '))}${row('Details (verbatim)', n.discrepancy.details)}${row('Observed time', n.discrepancy.observedTime)}${row('Urgency / outage', `${n.discrepancy.urgency} / ${n.discrepancy.outageCategory}`)}${row('Immediate action', n.discrepancy.immediateAction)}${row('State', n.discrepancy.actionState)}${row('Management notified', `${n.discrepancy.managementNotified ?? ''} ${n.discrepancy.notificationRef ?? ''}`)}${row('Skipped-check explanation', n.discrepancy.skippedExplanation)}</table>` : ''}
${n.update ? `<h3>Update</h3><table>${row('Kind', n.update.kind)}${row('Text (verbatim)', n.update.text)}${row('Event local time', n.update.eventLocal)}${row('Attention', n.update.attention)}${row('Outage category', n.update.outageCategory)}${row('State', n.update.actionState)}</table>` : ''}
${n.correction ? `<h3>Correction request</h3><table>${row('Refers to', n.correction.ref)}${row('Reason', n.correction.reason)}${row('Details', n.correction.details)}</table>` : ''}
${n.checkNotes ? `<h3>Notes (verbatim)</h3><div class="pre">${esc(n.checkNotes)}</div>` : ''}
<h3>Validation</h3><ul>${n.issues.map((i) => `<li>${esc(i.severity)}: ${esc(i.message)}</li>`).join('') || '<li>none</li>'}</ul>
<h3>Revisions</h3><table>${d.revisions.map((v) => row(`Revision ${v.revision}`, `${fmtLocal(v.changed_at_utc, z, 'yyyy-MM-dd HH:mm')} by ${v.changed_by}: ${v.reason}`)).join('')}</table>
${d.parent ? `<div>Parent: ${esc(d.parent.display_id)}</div>` : ''}${d.children.length ? `<div>Linked entries: ${d.children.map((c) => esc(c.display_id)).join(', ')}</div>` : ''}
<p style="font-size:9px;color:#555">Printed ${esc(fmtLocal(new Date().toISOString(), z, 'yyyy-MM-dd HH:mm'))}. Internal — DSV restricted.</p></body></html>`;
}

/** Complete local record as one JSON document: every original submission (verbatim), normalized reports, all revisions/corrections, exceptions, briefings and the audit trail. Contains no credentials (none are stored in the database). */
export function archiveJson(db: DB, meta: { site: string; app: string; exportedAtUtc: string }): string {
  const all = (sql: string) => db.prepare(sql).all() as Row[];
  const parse = (s: string | null) => { if (s == null) return null; try { return JSON.parse(s); } catch { return s; } };
  const doc = {
    format: 'dsv-shift-archive/1', exportedAtUtc: meta.exportedAtUtc, site: meta.site, app: meta.app,
    counts: {} as Record<string, number>,
    originalSubmissions: all('SELECT * FROM intake_records ORDER BY submitted_at_utc, id').map((r) => ({ ...r, answers: parse(r.answers_json), raw: parse(r.raw_json), validation_issues: parse(r.validation_issues_json), answers_json: undefined, raw_json: undefined, validation_issues_json: undefined })),
    reports: all('SELECT * FROM shift_reports ORDER BY submitted_at_utc, display_id').map((r) => ({ ...r, normalized: parse(r.normalized_json), normalized_json: undefined })),
    revisionsAndCorrections: all('SELECT * FROM report_revisions ORDER BY report_id, revision').map((r) => ({ ...r, normalized: parse(r.normalized_json), normalized_json: undefined })),
    exceptions: all('SELECT * FROM exceptions ORDER BY first_seen_utc'),
    exceptionEvents: all('SELECT * FROM exception_events ORDER BY rowid'),
    briefings: all('SELECT id, summary_id, cadence, period_start, period_end, revision, generated_at_utc, data_cutoff_utc, state, trigger, mode, input_hash, facts_json, narrative_json, html FROM publications ORDER BY period_start, revision').map((r) => ({ ...r, facts: parse(r.facts_json), narrative: parse(r.narrative_json), facts_json: undefined, narrative_json: undefined })),
    audit: all('SELECT * FROM audit_events ORDER BY id').map((r) => ({ ...r, details: parse(r.details_json), details_json: undefined })),
  };
  doc.counts = { originalSubmissions: doc.originalSubmissions.length, reports: doc.reports.length, revisionsAndCorrections: doc.revisionsAndCorrections.length, exceptions: doc.exceptions.length, briefings: doc.briefings.length, audit: doc.audit.length };
  return JSON.stringify(doc, null, 2);
}
