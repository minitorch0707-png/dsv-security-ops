import { randomUUID } from 'node:crypto';
import type { SiteConfig } from '../core/config';
import { matchSlot, normalizeAnswers } from '../core/normalize';
import { deriveExceptions, maxSeverity, type ExceptionCandidate } from '../core/rules';
import { findSlotsByStart, slotsForServiceRange, type Slot } from '../core/roster';
import type { IntakeEnvelope, NormalizedSubmission, ReportStatus, Severity, ValidationIssue } from '../core/types';
import { tx, type DB } from './db';

export type Clock = () => string;
export const systemClock: Clock = () => new Date().toISOString();

export type IngestResult = {
  intakeId: string;
  reportId: string | null;
  displayId: string | null;
  duplicateDelivery: boolean;
  status: ReportStatus | null;
  issues: ValidationIssue[];
  exceptionIds: string[];
  alertKeys: string[];
};

export const idempotencyKeyFor = (e: Pick<IntakeEnvelope, 'tenantId' | 'formId' | 'responseId'>) => `${e.tenantId}|${e.formId}|${e.responseId}`;

export function audit(db: DB, at: string, actor: string, action: string, entityType: string, entityId: string, details?: unknown) {
  db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(at, actor, action, entityType, entityId, details === undefined ? null : JSON.stringify(details));
}

type Row = Record<string, any>;

function uniqueDisplayId(db: DB, base: string, prefix: string): string {
  const exists = (id: string) => !!db.prepare('SELECT 1 FROM shift_reports WHERE display_id = ?').get(id);
  if (prefix === '' && !exists(base)) return base;
  for (let i = prefix === 'X' ? 2 : 1; i < 1000; i++) {
    const id = `${base}-${prefix}${i}`;
    if (!exists(id)) return id;
  }
  throw new Error('display id space exhausted');
}

function findReportByRef(db: DB, ref: string | null): Row | undefined {
  if (!ref) return undefined;
  const r = ref.trim().toUpperCase();
  return (db.prepare('SELECT * FROM shift_reports WHERE upper(display_id) = ? OR upper(id) = ?').get(r, r) as Row | undefined);
}

function activeStartReportsForSlot(db: DB, slotKey: string): Row[] {
  return db.prepare("SELECT * FROM shift_reports WHERE slot_key = ? AND kind = 'start_checklist' AND status IN ('accepted','needs_review','duplicate_review') ORDER BY received_at_utc, id").all(slotKey) as Row[];
}

/**
 * Idempotent ingestion of one intake envelope. Retries/duplicate deliveries of the same
 * provider response return the existing record unchanged (delivery_count increments).
 */
export function ingest(db: DB, cfg: SiteConfig, env: IntakeEnvelope, now: Clock = systemClock): IngestResult {
  return tx(db, () => {
    const key = idempotencyKeyFor(env);
    const existing = db.prepare('SELECT * FROM intake_records WHERE idempotency_key = ?').get(key) as Row | undefined;
    if (existing) {
      db.prepare('UPDATE intake_records SET delivery_count = delivery_count + 1, last_delivery_utc = ? WHERE id = ?').run(now(), existing.id);
      const rep = db.prepare('SELECT id, display_id, status FROM shift_reports WHERE intake_id = ?').get(existing.id) as Row | undefined;
      audit(db, now(), 'system:ingest', 'duplicate_delivery_ignored', 'intake', existing.id, { idempotencyKey: key });
      return { intakeId: existing.id, reportId: rep?.id ?? null, displayId: rep?.display_id ?? null, duplicateDelivery: true, status: rep?.status ?? null, issues: JSON.parse(existing.validation_issues_json), exceptionIds: [], alertKeys: [] };
    }

    const t = now();
    const n = normalizeAnswers(env);
    const match = n.submissionType === 'start_checklist' || n.submissionType === 'shift_update' ? matchSlot(cfg, n, env.submittedAt.utc) : { slot: null, candidates: [], timeliness: 'unassigned' as const, issues: [] };
    const issues = [...n.issues, ...(n.submissionType === 'start_checklist' ? match.issues : match.issues.filter((i) => i.code !== 'off_roster' && i.code !== 'ambiguous_slot'))];
    const hasErrors = issues.some((i) => i.severity === 'error');

    const intakeId = randomUUID();
    db.prepare(`INSERT INTO intake_records (id, idempotency_key, environment, transport, tenant_id, form_id, response_id, schema_version,
      responder_upn, responder_name, responder_directory_id, identity_source, submitted_at_utc, submitted_at_raw, submitted_at_source,
      received_at_utc, ingested_at_utc, answers_json, raw_json, validation_state, validation_issues_json, cloud_alert_json, last_delivery_utc)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      intakeId, key, env.environment, env.transport, env.tenantId, env.formId, env.responseId, env.schemaVersion,
      env.responder.upn, env.responder.displayName ?? null, env.responder.directoryId ?? null, env.responder.source,
      env.submittedAt.utc, env.submittedAt.raw, env.submittedAt.source, env.receivedAtUtc, t,
      JSON.stringify(env.answers), JSON.stringify(env.raw ?? null), hasErrors ? 'invalid' : issues.some((i) => i.severity === 'warning') ? 'warnings' : 'valid',
      JSON.stringify(issues), env.cloudAlert ? JSON.stringify(env.cloudAlert) : null, t,
    );
    audit(db, t, env.responder.upn ?? 'unknown', 'intake_received', 'intake', intakeId, { transport: env.transport, responseId: env.responseId, submittedAtSource: env.submittedAt.source });

    let slot: Slot | null = match.slot;
    let parent: Row | undefined;
    let status: ReportStatus;
    let statusReason: string | null = null;
    let displayId: string;
    const base = `${cfg.orgPrefix}-${cfg.siteId}`;

    if (n.submissionType === 'start_checklist') {
      if (slot) {
        const others = activeStartReportsForSlot(db, slot.slotKey);
        if (others.length) {
          status = 'duplicate_review';
          statusReason = `Another start-of-shift checklist already claims ${slot.displayId}; manager must choose the canonical record.`;
          for (const o of others) {
            if (o.status !== 'duplicate_review') {
              db.prepare("UPDATE shift_reports SET status = 'duplicate_review', status_reason = ?, updated_at_utc = ? WHERE id = ?").run('Collision: a second submission claims this slot.', t, o.id);
              audit(db, t, 'system:ingest', 'collision_detected', 'report', o.id, { slotKey: slot.slotKey });
            }
          }
          db.prepare("INSERT INTO slot_collisions (slot_key, state, created_at_utc) VALUES (?, 'open', ?) ON CONFLICT(slot_key) DO UPDATE SET state='open', canonical_report_id=NULL").run(slot.slotKey, t);
          displayId = uniqueDisplayId(db, slot.displayId, 'X');
        } else {
          status = hasErrors ? 'needs_review' : 'accepted';
          displayId = uniqueDisplayId(db, slot.displayId, '');
          if (displayId !== slot.displayId) displayId = uniqueDisplayId(db, slot.displayId, 'X');
        }
      } else {
        status = 'needs_review';
        statusReason = 'Not matched to a rostered shift.';
        displayId = uniqueDisplayId(db, `${base}-INTAKE-${intakeId.slice(0, 8).toUpperCase()}`, '');
      }
    } else if (n.submissionType === 'shift_update') {
      parent = findReportByRef(db, n.update?.sourceRef ?? null);
      if (n.update?.sourceRef && !parent) issues.push({ code: 'unknown_reference', severity: 'warning', field: 'source_report_ref', message: `Report ${n.update.sourceRef} not found` });
      if (!parent && slot) {
        const cands = activeStartReportsForSlot(db, slot.slotKey);
        if (cands.length === 1) parent = cands[0];
      }
      if (parent && !slot && parent.slot_key) slot = slotFromKey(cfg, parent.slot_key);
      status = parent ? 'linked' : 'pending_link';
      if (!parent) issues.push({ code: 'unlinked_update', severity: 'info', message: 'Update not yet linked to a start-of-shift report; linked by site/date/shift when one exists.' });
      const anchor = parent?.display_id ?? slot?.displayId ?? `${base}-INTAKE-${intakeId.slice(0, 8).toUpperCase()}`;
      displayId = uniqueDisplayId(db, anchor.replace(/-X\d+$/, ''), 'U');
    } else if (n.submissionType === 'correction') {
      parent = findReportByRef(db, n.correction?.ref ?? null);
      if (!parent) issues.push({ code: 'unknown_reference', severity: 'error', field: 'correction_ref', message: `Report ${n.correction?.ref ?? '(blank)'} not found` });
      if (parent?.slot_key) slot = slotFromKey(cfg, parent.slot_key);
      status = 'needs_review';
      statusReason = 'Correction awaiting manager review.';
      const anchor = parent?.display_id ?? `${base}-INTAKE-${intakeId.slice(0, 8).toUpperCase()}`;
      displayId = uniqueDisplayId(db, anchor.replace(/-X\d+$/, ''), 'C');
    } else {
      status = 'needs_review';
      statusReason = 'Unrecognised submission type.';
      displayId = uniqueDisplayId(db, `${base}-INTAKE-${intakeId.slice(0, 8).toUpperCase()}`, '');
    }

    const reportId = randomUUID();
    db.prepare(`INSERT INTO shift_reports (id, display_id, intake_id, kind, site_id, slot_key, parent_report_id, shift_type, shift_start_date, service_date, week_start,
      submitted_at_utc, received_at_utc, timeliness, status, status_reason, revision, normalized_json, responder_upn, responder_name, created_at_utc, updated_at_utc)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)`).run(
      reportId, displayId, intakeId, n.submissionType ?? 'unknown', cfg.siteId, slot?.slotKey ?? null, parent?.id ?? null,
      n.shiftType, n.shiftStartDate, slot?.serviceDate ?? null, slot?.weekStart ?? null,
      env.submittedAt.utc, env.receivedAtUtc, n.submissionType === 'start_checklist' ? match.timeliness : 'unassigned', status, statusReason,
      JSON.stringify({ ...n, issues }), env.responder.upn, env.responder.displayName ?? null, t, t,
    );
    db.prepare('UPDATE intake_records SET validation_issues_json = ? WHERE id = ?').run(JSON.stringify(issues), intakeId);
    db.prepare('INSERT INTO report_revisions (report_id, revision, slot_key, normalized_json, changed_by, changed_at_utc, reason) VALUES (?,?,?,?,?,?,?)')
      .run(reportId, 1, slot?.slotKey ?? null, JSON.stringify({ ...n, issues }), env.responder.upn ?? 'unknown', t, 'original submission');
    for (const c of n.checks) db.prepare('INSERT INTO check_results (report_id, check_key, status) VALUES (?,?,?)').run(reportId, c.key, c.status);
    audit(db, t, 'system:ingest', 'report_created', 'report', reportId, { displayId, status, slotKey: slot?.slotKey ?? null });

    // Backfill: a start report arriving after updates for the same slot links them.
    if (n.submissionType === 'start_checklist' && slot && status === 'accepted') {
      db.prepare("UPDATE shift_reports SET parent_report_id = ?, status = 'linked', updated_at_utc = ? WHERE kind = 'shift_update' AND status = 'pending_link' AND slot_key = ?").run(reportId, t, slot.slotKey);
    }

    const candidates = deriveExceptions(cfg.siteId, { ...n, issues }, cfg.alerts);
    // Validation errors on a start report go to the manager review queue too.
    if (n.submissionType === 'start_checklist' && hasErrors) {
      candidates.push({ caseKey: 'validation', kind: 'review', category: 'validation', checkKey: null, severity: 'medium', urgent: false, title: 'Submission needs review: ' + issues.filter((i) => i.severity === 'error').map((i) => i.code).join(', '), reasons: issues.filter((i) => i.severity === 'error').map((i) => `validation:${i.code}`) });
    }
    const { exceptionIds, alertKeys } = applyCandidates(db, cfg, candidates, { reportId, intakeId, slotKey: slot?.slotKey ?? null, displayId, at: env.submittedAt.utc, cloudAlert: env.cloudAlert }, t);
    return { intakeId, reportId, displayId, duplicateDelivery: false, status, issues, exceptionIds, alertKeys };
  });
}

export function slotFromKey(cfg: SiteConfig, slotKey: string): Slot | null {
  const [, serviceDate] = slotKey.split('|');
  return slotsForServiceRange(cfg, serviceDate, serviceDate).find((s) => s.slotKey === slotKey) ?? null;
}

function nextExceptionDisplayId(db: DB, cfg: SiteConfig, at: string): string {
  const d = at.slice(0, 10).replaceAll('-', '');
  const row = db.prepare("SELECT COUNT(*) AS c FROM exceptions WHERE display_id LIKE ?").get(`${cfg.orgPrefix}-${cfg.siteId}-EX-${d}-%`) as Row;
  let n = Number(row.c) + 1;
  for (;;) {
    const id = `${cfg.orgPrefix}-${cfg.siteId}-EX-${d}-${String(n).padStart(3, '0')}`;
    if (!db.prepare('SELECT 1 FROM exceptions WHERE display_id = ?').get(id)) return id;
    n++;
  }
}

type OccurrenceCtx = { reportId: string | null; intakeId: string | null; slotKey: string | null; displayId: string; at: string; cloudAlert?: IntakeEnvelope['cloudAlert'] };

/** Create or continue exception cases; enqueue one urgent alert per case (never per repeat occurrence). */
export function applyCandidates(db: DB, cfg: SiteConfig, candidates: ExceptionCandidate[], ctx: OccurrenceCtx, t: string): { exceptionIds: string[]; alertKeys: string[] } {
  const exceptionIds: string[] = [];
  const alertKeys: string[] = [];
  for (const c of candidates) {
    const perRecord = c.kind === 'review' || c.kind === 'coverage';
    const caseKey = perRecord ? `${c.caseKey}|${ctx.reportId ?? ctx.slotKey}` : c.caseKey;
    let exc = cfg.alerts.continueOpenCaseForSameCheck || perRecord
      ? (db.prepare("SELECT * FROM exceptions WHERE case_key = ? AND status != 'resolved' ORDER BY created_at_utc DESC LIMIT 1").get(caseKey) as Row | undefined)
      : undefined;
    let created = false;
    if (!exc) {
      const id = randomUUID();
      const displayId = nextExceptionDisplayId(db, cfg, ctx.at);
      db.prepare(`INSERT INTO exceptions (id, display_id, case_key, kind, category, check_key, severity, urgent, title, status, first_report_id, slot_key, first_seen_utc, last_seen_utc, created_at_utc, updated_at_utc)
        VALUES (?,?,?,?,?,?,?,?,?, 'open', ?,?,?,?,?,?)`).run(id, displayId, caseKey, c.kind, c.category, c.checkKey, c.severity, c.urgent ? 1 : 0, c.title, ctx.reportId, ctx.slotKey, ctx.at, ctx.at, t, t);
      db.prepare('INSERT INTO exception_events (exception_id, at_utc, actor, action, note) VALUES (?,?,?,?,?)').run(id, t, 'system:rules', 'detected', `${c.reasons.join('; ')} (source ${ctx.displayId}; rules ${cfg.alerts.rulesVersion})`);
      exc = db.prepare('SELECT * FROM exceptions WHERE id = ?').get(id) as Row;
      created = true;
    } else {
      const sev: Severity = maxSeverity(exc.severity, c.severity);
      const urgent = exc.urgent || c.urgent ? 1 : 0;
      db.prepare('UPDATE exceptions SET severity = ?, urgent = ?, last_seen_utc = max(last_seen_utc, ?), updated_at_utc = ? WHERE id = ?').run(sev, urgent, ctx.at, t, exc.id);
      exc = { ...exc, severity: sev, urgent };
    }
    const occ = db.prepare('INSERT OR IGNORE INTO exception_occurrences (exception_id, report_id, intake_id, slot_key, occurred_utc, reasons_json) VALUES (?,?,?,?,?,?)')
      .run(exc.id, ctx.reportId ?? '', ctx.intakeId, ctx.slotKey ?? '', ctx.at, JSON.stringify(c.reasons));
    if (!created && Number(occ.changes) > 0) {
      db.prepare('INSERT INTO exception_events (exception_id, at_utc, actor, action, note) VALUES (?,?,?,?,?)').run(exc.id, t, 'system:rules', 'repeat_occurrence', `Continuing issue reported again in ${ctx.displayId}`);
    }
    exceptionIds.push(exc.id);
    if (c.urgent) {
      const nkey = `alert|${exc.id}|urgent`;
      const fromFlow = ctx.cloudAlert && ctx.cloudAlert.state !== 'unknown';
      const payload = { kind: 'urgent_exception', exceptionId: exc.id, exceptionDisplayId: exc.display_id, category: exc.category, severity: 'urgent', sourceReportId: ctx.displayId, siteId: cfg.siteId, observedOrReportedUtc: ctx.at, assignmentPending: !ctx.slotKey, created };
      const res = db.prepare(`INSERT OR IGNORE INTO notification_outbox (id, notification_key, exception_id, channel, payload_json, state, created_at_utc, updated_at_utc, next_attempt_utc, last_error)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), nkey, exc.id, fromFlow ? 'm365_flow' : 'primary', JSON.stringify(payload), fromFlow ? (ctx.cloudAlert!.state === 'sent' ? 'delivered_by_flow' : 'failed') : 'queued', t, t, t, fromFlow && ctx.cloudAlert!.state === 'failed' ? 'Cloud flow reported delivery failure' : null);
      if (Number(res.changes) > 0) alertKeys.push(nkey);
    }
  }
  return { exceptionIds, alertKeys };
}

// ---------------------------------------------------------------- manager actions

export function exceptionAction(db: DB, id: string, action: 'acknowledge' | 'assign' | 'progress' | 'resolve' | 'reopen', actor: string, p: { owner?: string; dueDate?: string; note?: string; evidence?: string } = {}, now: Clock = systemClock) {
  return tx(db, () => {
    const e = db.prepare('SELECT * FROM exceptions WHERE id = ?').get(id) as Row | undefined;
    if (!e) throw new Error('Exception not found');
    const t = now();
    switch (action) {
      case 'acknowledge':
        if (e.status === 'resolved') throw new Error('Already resolved');
        db.prepare("UPDATE exceptions SET status = CASE WHEN status='open' THEN 'acknowledged' ELSE status END, acknowledged_by = coalesce(acknowledged_by, ?), acknowledged_at_utc = coalesce(acknowledged_at_utc, ?), updated_at_utc = ? WHERE id = ?").run(actor, t, t, id);
        break;
      case 'assign':
        if (!p.owner) throw new Error('Owner required');
        db.prepare('UPDATE exceptions SET owner = ?, due_date = ?, updated_at_utc = ? WHERE id = ?').run(p.owner, p.dueDate ?? null, t, id);
        break;
      case 'progress':
        if (!p.note) throw new Error('Note required');
        db.prepare("UPDATE exceptions SET status = 'in_progress', updated_at_utc = ? WHERE id = ?").run(t, id);
        break;
      case 'resolve':
        if (!p.note || p.note.trim().length < 3) throw new Error('A resolution note is required to close an exception');
        db.prepare("UPDATE exceptions SET status = 'resolved', resolved_by = ?, resolved_at_utc = ?, resolution_note = ?, resolution_evidence = ?, updated_at_utc = ? WHERE id = ?").run(actor, t, p.note, p.evidence ?? null, t, id);
        break;
      case 'reopen':
        db.prepare("UPDATE exceptions SET status = 'open', resolved_by = NULL, resolved_at_utc = NULL, updated_at_utc = ? WHERE id = ?").run(t, id);
        break;
    }
    db.prepare('INSERT INTO exception_events (exception_id, at_utc, actor, action, note) VALUES (?,?,?,?,?)').run(id, t, actor, action, [p.owner && `owner=${p.owner}`, p.dueDate && `due=${p.dueDate}`, p.note, p.evidence && `evidence=${p.evidence}`].filter(Boolean).join('; ') || null);
    audit(db, t, actor, `exception_${action}`, 'exception', id, p);
  });
}

/** Manager declares the canonical start-of-shift record for a collided slot. Others are kept as superseded. */
export function resolveCollision(db: DB, slotKey: string, canonicalReportId: string, rationale: string, actor: string, now: Clock = systemClock) {
  if (!rationale?.trim()) throw new Error('Rationale required');
  return tx(db, () => {
    const t = now();
    const reps = activeStartReportsForSlot(db, slotKey);
    if (!reps.some((r) => r.id === canonicalReportId)) throw new Error('Canonical report is not a claimant of this slot');
    for (const r of reps) {
      if (r.id === canonicalReportId) {
        const n = JSON.parse(r.normalized_json) as NormalizedSubmission;
        const errs = n.issues.some((i) => i.severity === 'error' && !['off_roster', 'ambiguous_slot'].includes(i.code));
        db.prepare('UPDATE shift_reports SET status = ?, status_reason = ?, updated_at_utc = ? WHERE id = ?').run(errs ? 'needs_review' : 'accepted', `Declared canonical by ${actor}: ${rationale}`, t, r.id);
      } else {
        db.prepare("UPDATE shift_reports SET status = 'superseded', status_reason = ?, updated_at_utc = ? WHERE id = ?").run(`Superseded by ${canonicalReportId.slice(0, 8)} (${actor}): ${rationale}`, t, r.id);
      }
    }
    db.prepare("UPDATE slot_collisions SET state = 'resolved', canonical_report_id = ?, rationale = ?, resolved_by = ?, resolved_at_utc = ? WHERE slot_key = ?").run(canonicalReportId, rationale, actor, t, slotKey);
    audit(db, t, actor, 'collision_resolved', 'slot', slotKey, { canonicalReportId, rationale });
  });
}

/**
 * Manager assigns an unmatched/needs-review start report to a slot, or accepts it as is.
 * Keeps the original; records a new revision with who/when/why.
 */
export function acceptReport(db: DB, cfg: SiteConfig, reportId: string, actor: string, rationale: string, slotKey?: string, now: Clock = systemClock) {
  if (!rationale?.trim()) throw new Error('Rationale required');
  return tx(db, () => {
    const t = now();
    const r = db.prepare('SELECT * FROM shift_reports WHERE id = ?').get(reportId) as Row;
    if (!r) throw new Error('Report not found');
    const target = slotKey ?? r.slot_key;
    if (!target) throw new Error('Choose a slot');
    const slot = slotFromKey(cfg, target);
    if (!slot) throw new Error('Unknown slot');
    const others = activeStartReportsForSlot(db, target).filter((o) => o.id !== reportId);
    const status: ReportStatus = others.length ? 'duplicate_review' : 'accepted';
    const rev = r.revision + 1;
    db.prepare('INSERT INTO report_revisions (report_id, revision, slot_key, normalized_json, changed_by, changed_at_utc, reason) VALUES (?,?,?,?,?,?,?)').run(reportId, rev, target, r.normalized_json, actor, t, `accepted/assigned: ${rationale}`);
    const sub = r.submitted_at_utc as string;
    const timeliness = sub > slot.dueUtc ? 'late' : sub < slot.earliestOnTimeUtc ? 'early' : 'on_time';
    db.prepare('UPDATE shift_reports SET slot_key = ?, service_date = ?, week_start = ?, timeliness = ?, status = ?, status_reason = ?, revision = ?, updated_at_utc = ? WHERE id = ?')
      .run(target, slot.serviceDate, slot.weekStart, timeliness, status, `Reviewed by ${actor}: ${rationale}`, rev, t, reportId);
    if (others.length) db.prepare("INSERT INTO slot_collisions (slot_key, state, created_at_utc) VALUES (?, 'open', ?) ON CONFLICT(slot_key) DO UPDATE SET state='open'").run(target, t);
    // Close the per-report validation review item.
    for (const e of db.prepare("SELECT id FROM exceptions WHERE case_key = ? AND status != 'resolved'").all(`validation|${reportId}`) as Row[]) {
      db.prepare("UPDATE exceptions SET status='resolved', resolved_by=?, resolved_at_utc=?, resolution_note=?, updated_at_utc=? WHERE id=?").run(actor, t, `Reviewed: ${rationale}`, t, e.id);
      db.prepare('INSERT INTO exception_events (exception_id, at_utc, actor, action, note) VALUES (?,?,?,?,?)').run(e.id, t, actor, 'resolve', `Report accepted: ${rationale}`);
    }
    audit(db, t, actor, 'report_accepted', 'report', reportId, { slotKey: target, rationale });
  });
}

/** Apply a guard correction (or a manager amendment) as a new revision of the parent report. */
export function applyCorrection(db: DB, cfg: SiteConfig, correctionReportId: string | null, parentReportId: string, changes: { checks?: { key: string; status: string }[]; shiftStartDate?: string; shiftType?: string }, actor: string, rationale: string, now: Clock = systemClock) {
  if (!rationale?.trim()) throw new Error('Rationale required');
  const res = tx(db, () => {
    const t = now();
    const p = db.prepare('SELECT * FROM shift_reports WHERE id = ?').get(parentReportId) as Row;
    if (!p) throw new Error('Parent report not found');
    const n = JSON.parse(p.normalized_json) as NormalizedSubmission;
    const before = JSON.stringify(n.checks);
    for (const ch of changes.checks ?? []) {
      const c = n.checks.find((x) => x.key === ch.key);
      if (c) c.status = ch.status as never;
    }
    if (changes.shiftStartDate) n.shiftStartDate = changes.shiftStartDate;
    if (changes.shiftType) n.shiftType = changes.shiftType as never;
    let slotKey = p.slot_key as string | null;
    if (changes.shiftStartDate || changes.shiftType) {
      const c = findSlotsByStart(cfg, n.shiftStartDate!, n.shiftType!);
      slotKey = c.length === 1 ? c[0].slotKey : null;
    }
    const rev = p.revision + 1;
    db.prepare('INSERT INTO report_revisions (report_id, revision, slot_key, normalized_json, changed_by, changed_at_utc, reason, source_report_id) VALUES (?,?,?,?,?,?,?,?)').run(parentReportId, rev, slotKey, JSON.stringify(n), actor, t, rationale, correctionReportId);
    const slot = slotKey ? slotFromKey(cfg, slotKey) : null;
    db.prepare('UPDATE shift_reports SET normalized_json = ?, revision = ?, slot_key = ?, service_date = ?, week_start = ?, shift_type = ?, shift_start_date = ?, updated_at_utc = ? WHERE id = ?')
      .run(JSON.stringify(n), rev, slotKey, slot?.serviceDate ?? null, slot?.weekStart ?? null, n.shiftType, n.shiftStartDate, t, parentReportId);
    for (const c of n.checks) db.prepare('INSERT INTO check_results (report_id, check_key, status) VALUES (?,?,?) ON CONFLICT(report_id, check_key) DO UPDATE SET status = excluded.status').run(parentReportId, c.key, c.status);
    if (correctionReportId) db.prepare("UPDATE shift_reports SET status = 'linked', parent_report_id = ?, status_reason = ?, updated_at_utc = ? WHERE id = ?").run(parentReportId, `Applied by ${actor} as revision ${rev}`, t, correctionReportId);
    for (const e of db.prepare("SELECT id FROM exceptions WHERE case_key = ? AND status != 'resolved'").all(`correction|${correctionReportId}`) as Row[]) {
      db.prepare("UPDATE exceptions SET status='resolved', resolved_by=?, resolved_at_utc=?, resolution_note=?, updated_at_utc=? WHERE id=?").run(actor, t, `Correction applied as revision ${rev}`, t, e.id);
    }
    audit(db, t, actor, 'report_amended', 'report', parentReportId, { revision: rev, correctionReportId, rationale, checksBefore: JSON.parse(before), changes });
    // New conditions introduced by the amendment are raised (existing ones are not duplicated).
    const cands = deriveExceptions(cfg.siteId, n, cfg.alerts).filter((c) => c.kind !== 'review');
    return applyCandidates(db, cfg, cands, { reportId: parentReportId, intakeId: p.intake_id, slotKey, displayId: p.display_id, at: t }, t);
  });
  return res;
}
