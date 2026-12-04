import { randomUUID } from 'node:crypto';
import type { SiteConfig } from '../core/config';
import { computeCoverage, type CoverageReport } from '../core/coverage';
import { FORM_SCHEMA_VERSION, type CheckStatus } from '../core/form-schema';
import { addDays, slotsForServiceRange } from '../core/roster';
import { computeFacts, inputHash, type ReportFacts, type ReportSnapshot, type SnapException, type SnapReport } from '../core/report';
import type { NormalizedSubmission } from '../core/types';
import type { DB } from './db';
import { applyCandidates, audit, systemClock, type Clock } from './pipeline';
import { getSync } from './state';

type Row = Record<string, any>;

export function summaryIdFor(cfg: SiteConfig, cadence: 'weekly' | 'daily', periodStart: string) {
  return `${cfg.orgPrefix}-${cfg.siteId}-${cadence === 'weekly' ? 'W' : 'D'}-${periodStart}`;
}

export function toSnapReport(r: Row): SnapReport {
  const n = JSON.parse(r.normalized_json) as NormalizedSubmission;
  const checks: Record<string, CheckStatus | null> = {};
  for (const c of n.checks) checks[c.key] = c.status;
  const notes = [n.discrepancy?.details, n.discrepancy?.immediateAction, n.discrepancy?.skippedExplanation, n.checkNotes, n.update?.text, n.correction?.details].filter((x): x is string => !!x);
  return {
    id: r.id, displayId: r.display_id, revision: r.revision, kind: r.kind, slotKey: r.slot_key, status: r.status, timeliness: r.timeliness,
    submittedAtUtc: r.submitted_at_utc, receivedAtUtc: r.received_at_utc, shiftType: r.shift_type, shiftStartDate: r.shift_start_date,
    checks, hasIssueFlag: n.hasIssueFlag, urgency: n.discrepancy?.urgency ?? null, outageCategory: n.discrepancy?.outageCategory ?? null,
    actionState: n.discrepancy?.actionState ?? n.update?.actionState ?? null, managementNotified: n.discrepancy?.managementNotified ?? null,
    updateKind: n.update?.kind ?? null, updateAttention: n.update?.attention ?? null, notes,
  };
}

const inRange = (d: string | null, a: string, b: string) => !!d && d >= a && d <= b;

/** Build the frozen, ordered snapshot for a period as of cutoffUtc. */
export function buildSnapshot(db: DB, cfg: SiteConfig, cadence: 'weekly' | 'daily', periodStart: string, cutoffUtc: string, environment: 'demo' | 'dsv'): ReportSnapshot {
  const periodEnd = cadence === 'weekly' ? addDays(periodStart, 6) : periodStart;
  const slots = slotsForServiceRange(cfg, periodStart, periodEnd);
  const rows = db.prepare("SELECT * FROM shift_reports WHERE (service_date BETWEEN ? AND ?) OR (slot_key IS NULL AND shift_start_date BETWEEN ? AND ?) ORDER BY submitted_at_utc, id")
    .all(periodStart, periodEnd, addDays(periodStart, -1), periodEnd) as Row[];
  const visible = rows.filter((r) => r.received_at_utc <= cutoffUtc);
  const snapReports = visible.map(toSnapReport);
  const covInput: CoverageReport[] = snapReports.map((r) => ({
    id: r.id, displayId: r.displayId, slotKey: r.slotKey, kind: r.kind, status: r.status, timeliness: r.timeliness as never,
    receivedAtUtc: r.receivedAtUtc, submittedAtUtc: r.submittedAtUtc, hasNotChecked: Object.values(r.checks).includes('not_checked'),
  }));
  const cov = computeCoverage(slots, covInput, cutoffUtc);
  const unassigned = snapReports.filter((r) => r.kind === 'start_checklist' && !r.slotKey && !['superseded', 'rejected'].includes(r.status));
  cov.summary.unassignedInputs = unassigned.length;
  cov.summary.receivedInputs += unassigned.length;

  const slotKeys = new Set(slots.map((s) => s.slotKey));
  const periodStartUtc = slots[0]?.startUtc ?? `${periodStart}T00:00:00Z`;
  const excRows = db.prepare('SELECT * FROM exceptions WHERE first_seen_utc <= ? ORDER BY first_seen_utc, id').all(cutoffUtc) as Row[];
  const exceptions: SnapException[] = [];
  for (const e of excRows) {
    const occ = db.prepare('SELECT o.*, r.display_id FROM exception_occurrences o LEFT JOIN shift_reports r ON r.id = o.report_id WHERE o.exception_id = ? ORDER BY o.occurred_utc').all(e.id) as Row[];
    const inPeriod = occ.filter((o) => o.occurred_utc <= cutoffUtc).filter((o) => (o.slot_key && slotKeys.has(o.slot_key)) || (!o.slot_key && rows.some((r) => r.id === o.report_id)));
    const resolvedByCutoff = e.status === 'resolved' && e.resolved_at_utc && e.resolved_at_utc <= cutoffUtc;
    const openAtCutoff = !resolvedByCutoff;
    const carriedOver = inPeriod.length === 0 && openAtCutoff && e.first_seen_utc < periodStartUtc && e.kind === 'security';
    if (!inPeriod.length && !carriedOver) continue;
    const nrow = db.prepare("SELECT state FROM notification_outbox WHERE exception_id = ? ORDER BY created_at_utc LIMIT 1").get(e.id) as Row | undefined;
    // Earlier cases of the same check (anywhere in the archive): lets the briefing say "this happened before".
    const earlier = e.kind === 'security' && e.check_key
      ? (db.prepare("SELECT display_id, first_seen_utc, status FROM exceptions WHERE check_key = ? AND kind = 'security' AND first_seen_utc < ? ORDER BY first_seen_utc").all(e.check_key, e.first_seen_utc) as Row[])
      : [];
    exceptions.push({
      ...(earlier.length ? { earlier: earlier.map((x) => ({ displayId: x.display_id, firstSeenUtc: x.first_seen_utc })) } : {}),
      id: e.id, displayId: e.display_id, kind: e.kind, category: e.category, checkKey: e.check_key, severity: e.severity, urgent: !!e.urgent, title: e.title,
      // Status as of cutoff (a later resolution does not rewrite a frozen period).
      status: resolvedByCutoff ? 'resolved' : e.status === 'resolved' ? 'open' : e.status,
      owner: e.owner, dueDate: e.due_date, firstSeenUtc: e.first_seen_utc, lastSeenUtc: e.last_seen_utc,
      acknowledgedAtUtc: e.acknowledged_at_utc && e.acknowledged_at_utc <= cutoffUtc ? e.acknowledged_at_utc : null,
      resolvedAtUtc: resolvedByCutoff ? e.resolved_at_utc : null, resolutionNote: resolvedByCutoff ? e.resolution_note : null,
      notificationState: nrow?.state ?? null,
      occurrencesInPeriod: inPeriod.map((o) => ({ reportId: o.report_id, displayId: o.display_id ?? o.slot_key, slotKey: o.slot_key || null })),
      totalOccurrences: occ.length, carriedOver,
    });
  }

  // Standalone: data arrives by manual Forms-export import, so "freshness" is the latest import time (never an automatic-sync staleness alarm).
  const lastImport = (db.prepare("SELECT MAX(at_utc) m FROM audit_events WHERE action = 'forms_import'").get() as { m: string | null }).m;
  const manual = environment === 'dsv' && lastImport !== null;
  const sync = manual ? { ...getSync(db), source: 'forms-import', lastSuccessUtc: lastImport, watermark: null } : getSync(db);
  const staleMs = cfg.schedule.staleSyncMinutes * 60_000;
  const stale = manual ? false : environment === 'dsv' ? !sync.lastSuccessUtc || Date.parse(cutoffUtc) - Date.parse(sync.lastSuccessUtc) > staleMs : false;

  const prior = cadence === 'weekly'
    ? (db.prepare("SELECT summary_id, revision, snapshot_json FROM publications WHERE site_id = ? AND cadence = 'weekly' AND period_start = ? AND state IN ('published','published_stale') ORDER BY revision DESC LIMIT 1").get(cfg.siteId, addDays(periodStart, -7)) as Row | undefined)
    : undefined;
  let priorOut: ReportSnapshot['prior'] = null;
  if (prior) {
    const ps = JSON.parse(prior.snapshot_json) as ReportSnapshot;
    const byCat: Record<string, number> = {};
    for (const e of ps.exceptions) if (e.kind === 'security' && e.occurrencesInPeriod.length) byCat[e.category] = (byCat[e.category] ?? 0) + 1;
    priorOut = { summaryId: prior.summary_id, revision: prior.revision, coverage: ps.coverage, securityExceptionsByCategory: byCat };
  }

  const rosterVersions = [...new Set(slots.map((s) => s.rosterVersion))];
  return {
    snapshotVersion: 1, environment, siteId: cfg.siteId, siteName: cfg.displayName, timeZone: cfg.timeZone, cadence, periodStart, periodEnd,
    summaryId: summaryIdFor(cfg, cadence, periodStart), cutoffUtc, configVersion: cfg.configVersion, rulesVersion: cfg.alerts.rulesVersion,
    rosterVersions, exampleRoster: rosterVersions.some((v) => cfg.roster.find((r) => r.version === v)?.exampleTimes === true),
    formSchemaVersion: FORM_SCHEMA_VERSION,
    sync: { source: sync.source, lastSuccessUtc: sync.lastSuccessUtc, watermark: sync.watermark, stale },
    slots: cov.slots.map((x) => ({
      slotKey: x.slot.slotKey, displayId: x.slot.displayId, serviceDate: x.slot.serviceDate, shiftType: x.slot.shiftType, startLocal: x.slot.startLocal, endLocal: x.slot.endLocal,
      status: x.status, canonicalReportId: x.canonicalReportId, canonicalDisplayId: x.canonicalDisplayId, claimantReportIds: x.claimantReportIds, incompleteInspection: x.incompleteInspection, dstNote: x.slot.dstNote,
    })),
    reports: snapReports.filter((r) => r.kind === 'start_checklist' && r.slotKey && slotKeys.has(r.slotKey)),
    unassigned,
    updates: snapReports.filter((r) => r.kind !== 'start_checklist'),
    exceptions,
    coverage: cov.summary,
    prior: priorOut,
  };
}

export function snapshotAndFacts(db: DB, cfg: SiteConfig, cadence: 'weekly' | 'daily', periodStart: string, cutoffUtc: string, env: 'demo' | 'dsv'): { snapshot: ReportSnapshot; facts: ReportFacts; hash: string } {
  const snapshot = buildSnapshot(db, cfg, cadence, periodStart, cutoffUtc, env);
  return { snapshot, facts: computeFacts(snapshot), hash: inputHash(snapshot) };
}

/**
 * Coverage exceptions: a missing expected start-of-shift checklist becomes a coverage
 * exception once overdue (not a security incident). Auto-resolves if a report later arrives.
 */
export function evaluateCoverageExceptions(db: DB, cfg: SiteConfig, fromServiceDate: string, toServiceDate: string, now: Clock = systemClock): { created: number; resolved: number } {
  const t = now();
  const live = goLiveDate(db, cfg);
  if (!live) return { created: 0, resolved: 0 };
  const slots = slotsForServiceRange(cfg, fromServiceDate < live ? live : fromServiceDate, toServiceDate).filter((s) => !s.cancelled);
  let created = 0;
  let resolved = 0;
  for (const s of slots) {
    const has = db.prepare("SELECT 1 FROM shift_reports WHERE slot_key = ? AND kind = 'start_checklist' AND status IN ('accepted','needs_review','duplicate_review') LIMIT 1").get(s.slotKey);
    const caseKey = `coverage|missing|${s.slotKey}`;
    const open = db.prepare("SELECT id FROM exceptions WHERE case_key = ? AND status != 'resolved'").get(caseKey) as Row | undefined;
    if (!has && t > s.dueUtc && !open) {
      const any = db.prepare('SELECT 1 FROM exceptions WHERE case_key = ?').get(caseKey);
      if (any) continue; // was resolved by a manager (e.g. confirmed no-show); do not recreate
      const r = applyCandidates(db, cfg, [{ caseKey: 'coverage|missing', kind: 'coverage', category: 'missing_checklist', checkKey: null, severity: 'medium', urgent: false, title: `Missing start-of-shift checklist: ${s.displayId}`, reasons: ['coverage:overdue'] }], { reportId: null, intakeId: null, slotKey: s.slotKey, displayId: s.displayId, at: s.dueUtc }, t);
      if (r.exceptionIds.length) created++;
      audit(db, t, 'system:coverage', 'missing_flagged', 'slot', s.slotKey);
    } else if (has && open) {
      db.prepare("UPDATE exceptions SET status = 'resolved', resolved_by = 'system:coverage', resolved_at_utc = ?, resolution_note = 'Start-of-shift checklist received (late).', updated_at_utc = ? WHERE id = ?").run(t, t, open.id);
      db.prepare('INSERT INTO exception_events (exception_id, at_utc, actor, action, note) VALUES (?,?,?,?,?)').run(open.id, t, 'system:coverage', 'resolve', 'Report received');
      resolved++;
    }
  }
  return { created, resolved };
}

export const newId = () => randomUUID();

/** Coverage is only tracked from go-live: never flag slots before the system existed. */
export function goLiveDate(db: DB, cfg: SiteConfig): string | null {
  if (cfg.coverageStartDate) return cfg.coverageStartDate;
  const r = db.prepare('SELECT min(week_start) w FROM shift_reports WHERE week_start IS NOT NULL').get() as Row | undefined;
  return (r?.w as string | null) ?? null;
}
