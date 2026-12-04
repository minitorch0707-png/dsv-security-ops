/**
 * The desktop's single, bounded API surface. Every renderer call goes through `callApi`,
 * which checks the method is known, the caller's role allows it, and parameters validate.
 * Pure Node (no Electron imports) so it is unit-testable and reusable.
 */
import { DateTime } from 'luxon';
import QRCode from 'qrcode';
import { CHECKS, SHIFT_TYPES, FORM_SCHEMA_VERSION } from '../core/form-schema';
import { addDays, slotsForServiceRange, validateContinuity, weekStartFor, periodFor } from '../core/roster';
import { aiHealth, assertLocalOnly, diagnoseAi, type AiDiagnosis } from '../core/ai/ollama';
import { ollamaInstalled } from '../core/ai/detect';
import { computeCoverage, type CoverageReport } from '../core/coverage';
import { esc } from '../core/render';
import { BRAND, logoBlock } from '../core/brand';
import { acceptReport, applyCorrection, exceptionAction, resolveCollision, ingest, idempotencyKeyFor } from '../store/pipeline';
import { goLiveDate, snapshotAndFacts, toSnapReport } from '../store/snapshot';
import { publishPeriod, scheduledRunUtc } from '../store/publish';
import { archiveJson, auditScopeCsv, exceptionsCsv, recordDetail, recordPrintHtml } from '../store/exports';
import { ask, type AskContext } from '../store/ask';

/** Follow-up context comes back from the renderer: keep only known, bounded fields. */
function sanitizeContext(c: any): AskContext {
  const arr = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length < 80).slice(0, max) : undefined);
  const r = c.range && isDate(c.range.from) && isDate(c.range.to) ? { from: c.range.from, to: c.range.to, label: String(c.range.label ?? '').slice(0, 40) } : undefined;
  return { topicChecks: arr(c.topicChecks)?.filter((k) => CHECKS.some((x) => x.key === k)), exceptionIds: arr(c.exceptionIds, 50), range: r, intent: typeof c.intent === 'string' ? c.intent.slice(0, 20) : undefined };
}
import { checkBaseUrl, normalizeBaseUrl, pairRelay, testRelay } from '../adapters/relay/feed';
import os from 'node:os';
import { getLive } from '../store/live';
import { getJson, setJson } from '../store/state';
import { formsFolder, saveFormFiles } from '../worker/formFiles';
import { EMAIL_KINDS, emailConfig, emailStatus, recipients } from '../worker/email';
import { getHandover } from '../store/handover';
import { recordLocalAction, syncActions } from '../worker/sharedActions';
import { APP_VERSION } from '../worker/runtime';
import { reconcileNotification } from '../adapters/notify/outbox';
import fs from 'node:fs';
import path from 'node:path';
import { readFormsExport } from '../adapters/import/formsExport';
import { health, runCycle } from '../worker/jobs';
import { seedDemo } from '../worker/seed';
import type { Runtime } from '../worker/runtime';
import type { SiteConfig } from '../core/config';

type Row = Record<string, any>;
export type Role = 'viewer' | 'manager' | 'admin';
export type User = { upn: string; name: string; roles: Role[]; source: 'demo_local_operator' | 'local_operator' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v) && DateTime.fromISO(v).isValid;
const str = (v: unknown, max = 2000): string => { if (typeof v !== 'string') throw new Error('Expected text'); if (v.length > max) throw new Error('Text too long'); return v; };
const oneOf = <T extends string>(v: unknown, xs: readonly T[]): T => { if (!xs.includes(v as T)) throw new Error('Invalid choice'); return v as T; };
const date = (v: unknown) => { if (!isDate(v)) throw new Error('Expected YYYY-MM-DD'); return v; };

export type HostServices = {
  saveFile(defaultName: string, content: string | Buffer, filters: { name: string; extensions: string[] }[]): Promise<string | null>;
  pdfFromHtml(html: string): Promise<Buffer>;
  pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  resetAndRelaunch(rt: Runtime): void;
  /** Feed key lives in the OS encrypted store (Electron safeStorage). Never returned to the renderer. */
  setRelayToken(token: string | null): void;
  hasRelayToken(): boolean;
  canStoreSecrets?(): boolean;
  copyText(text: string): void;
  pickFolder?(): Promise<string | null>;
  openPath?(p: string): Promise<void>;
  /** Background job (scheduler) install state; null where unsupported. */
  background?: { status(): Promise<{ installed: boolean; detail: string; supported: boolean }>; install(): Promise<{ installed: boolean; detail: string }>; remove(): Promise<{ installed: boolean; detail: string }> };
};

type Handler = (rt: Runtime, p: any, user: User, host: HostServices) => unknown;
const M: Record<string, { role: Role; fn: Handler }> = {};
const def = (name: string, role: Role, fn: Handler) => { M[name] = { role, fn }; };

export async function aiDiagnosis(rt: Runtime, installed: boolean | null = ollamaInstalled(), status?: Awaited<ReturnType<typeof aiHealth>>): Promise<AiDiagnosis> {
  const h = status ?? await aiHealth(rt.app.ai);
  const row = rt.db.prepare('SELECT narrative_json, generated_at_utc FROM publications ORDER BY generated_at_utc DESC LIMIT 1').get() as Row | undefined;
  let last: { mode: string; fallbackReason?: string | null; at?: string | null } | null = null;
  if (row) { try { const n = JSON.parse(row.narrative_json); last = { mode: n.mode, fallbackReason: n.fallbackReason ?? null, at: row.generated_at_utc }; } catch { /* ignore */ } }
  return diagnoseAi(h, rt.app.ai, installed, last);
}

const slim = (l: ReturnType<typeof getLive>) => (l ? { kind: l.kind, periodStart: l.periodStart, periodEnd: l.facts?.identification.periodEnd ?? l.periodStart, summaryId: l.facts?.identification.summaryId ?? null, generatedAtUtc: l.generatedAtUtc, mode: l.mode, modelLabel: l.modelLabel, fallbackReason: l.fallbackReason, recordCount: l.recordCount, html: l.html, highlights: l.highlights ?? null, brief: l.facts?.brief ?? null, coverage: l.facts ? summarizeCoverage(l.facts) : null, lastSyncUtc: l.lastSyncUtc ?? null } : null);
/** Coverage counts for the at-a-glance row (same numbers and labels as the PDF). */
const summarizeCoverage = (f: any) => { const c = f.coverage; return { expected: c.expected, submitted: c.accepted + c.validationIssue + c.duplicateReview, onTime: c.onTime, late: c.late, missing: c.missing, review: c.validationIssue + c.duplicateReview, due: c.pending }; };
const formUrlOf = (rt: Runtime) => (rt.app.relay.baseUrl ? `${normalizeBaseUrl(rt.app.relay.baseUrl)}/f` : rt.app.intake.formUrl || '');
const relayInfo = (rt: Runtime, host: HostServices) => ({ label: rt.app.relay.label ?? null, pairedAtUtc: rt.app.relay.pairedAtUtc ?? null, baseUrl: rt.app.relay.baseUrl, hasToken: host.hasRelayToken() || !!rt.relayToken(), formUrl: formUrlOf(rt) || null, configured: !!rt.app.relay.baseUrl });
const lastAiSuccess = (rt: Runtime) => {
  const p = rt.db.prepare("SELECT generated_at_utc FROM publications WHERE mode = 'ollama' ORDER BY generated_at_utc DESC LIMIT 1").get() as Row | undefined;
  const t = getJson<any>(rt.db, 'worker_state', 'ai_test', null);
  const cands = [p?.generated_at_utc, t?.mode === 'ollama' ? t.atUtc : null, ...(['daily', 'weekToDate'] as const).map((k) => { const l = getLive(rt.db, k); return l?.mode === 'ollama' ? l.generatedAtUtc : null; })].filter(Boolean) as string[];
  return cands.sort().pop() ?? null;
};
const finalFiles = (rt: Runtime) => rt.db.prepare("SELECT at_utc, entity_id AS summary_id, details_json FROM audit_events WHERE action = 'briefing_files_saved' ORDER BY id DESC LIMIT 5").all().map((r: any) => ({ at: r.at_utc, summaryId: r.summary_id, ...JSON.parse(r.details_json) }));
export function archiveState(rt: Runtime): { kind: 'demo' | 'not_connected' | 'empty' | 'pilot' | 'live'; label: string; detail: string } {
  if (rt.env === 'demo') return { kind: 'demo', label: 'DEMO — synthetic data', detail: 'Developer demo database.' };
  const n = Number((rt.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as Row).c);
  const pilot = /pilot|test/i.test(rt.app.relay.label ?? '');
  if (!rt.app.relay.baseUrl && n === 0) return { kind: 'not_connected', label: 'EMPTY — no form connected', detail: 'Connect the guard form in Setup.' };
  if (n === 0) return { kind: 'empty', label: pilot ? 'PILOT — empty archive' : 'EMPTY ARCHIVE', detail: 'Waiting for the first submission.' };
  if (pilot) return { kind: 'pilot', label: 'PILOT DATA — test form, not operational', detail: rt.app.relay.label ?? '' };
  return { kind: 'live', label: 'LIVE ARCHIVE', detail: rt.app.relay.label ?? rt.app.relay.baseUrl };
}
const today = (rt: Runtime) => DateTime.now().setZone(rt.site.timeZone).toISODate()!;

def('whoami', 'viewer', (rt, _p, user) => ({ user, environment: rt.env, archive: archiveState(rt), site: { id: rt.site.siteId, name: rt.site.displayName, zone: rt.site.timeZone }, formSchemaVersion: FORM_SCHEMA_VERSION, checks: CHECKS.map((c) => ({ key: c.key, label: c.label })), shiftTypes: SHIFT_TYPES }));

def('overview', 'viewer', async (rt, _p, _u, host) => {
  const t = today(rt);
  const curWeek = weekStartFor(t, rt.site.schedule.weekStartsOn);
  const lastWeek = addDays(curWeek, -7);
  const pub = rt.db.prepare("SELECT id, summary_id, revision, generated_at_utc, state, mode, period_start, facts_json, html FROM publications WHERE cadence='weekly' ORDER BY period_start DESC, revision DESC LIMIT 1").get() as Row | undefined;
  const live = snapshotAndFacts(rt.db, rt.site, 'weekly', curWeek, new Date().toISOString(), rt.env);
  const urgent = rt.db.prepare("SELECT id, display_id, title, severity, status, category, first_seen_utc, owner FROM exceptions WHERE urgent = 1 AND status != 'resolved' ORDER BY first_seen_utc DESC").all();
  const review = Number((rt.db.prepare("SELECT COUNT(*) c FROM shift_reports WHERE status IN ('needs_review','duplicate_review')").get() as Row).c);
  const ai = await aiHealth(rt.app.ai);
  return {
    environment: rt.env, health: health(rt), ai, aiDiag: await aiDiagnosis(rt, undefined, ai),
    briefing: pub ? (() => { const f = JSON.parse(pub.facts_json); let hl = null; try { hl = JSON.parse(pub.narrative_json).highlights ?? null; } catch { /* old */ } return { id: pub.id, summaryId: pub.summary_id, revision: pub.revision, generatedAtUtc: pub.generated_at_utc, state: pub.state, mode: pub.mode, periodStart: pub.period_start, periodEnd: f.identification?.periodEnd, facts: f, brief: f.brief ?? null, highlights: f.brief ? hl : null, coverage: summarizeCoverage(f), html: pub.html }; })() : null,
    openIssues: Number((rt.db.prepare("SELECT COUNT(*) c FROM exceptions WHERE status != 'resolved' AND kind != 'coverage'").get() as Row).c),
    expectedBriefing: (() => { const due = scheduledRunUtc(rt.site, lastWeek); const p = new Date().toISOString() < due ? lastWeek : curWeek; return { periodStart: p, scheduledUtc: scheduledRunUtc(rt.site, p) }; })(),
    goLive: goLiveDate(rt.db, rt.site),
    currentWeek: { periodStart: curWeek, facts: live.facts },
    urgent, reviewCount: review, formUrl: formUrlOf(rt) || null,
    relay: relayInfo(rt, host), live: { daily: slim(getLive(rt.db, 'daily')), weekToDate: slim(getLive(rt.db, 'weekToDate')) },
    records: Number((rt.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as Row).c),
    lastRecord: ((rt.db.prepare('SELECT MAX(received_at_utc) m FROM intake_records').get() as Row).m as string | null) ?? null,
    sources: rt.db.prepare('SELECT transport, COUNT(*) c FROM intake_records GROUP BY transport').all(),
    aiTest: getJson(rt.db, 'worker_state', 'ai_test', null),
    finals: finalFiles(rt), archive: archiveState(rt), outputFolder: rt.app.output?.folder || rt.defaultOutputDir || null,
  };
});

def('publications', 'viewer', (rt) => rt.db.prepare('SELECT id, summary_id, cadence, period_start, period_end, revision, generated_at_utc, data_cutoff_utc, state, trigger, mode, input_hash, created_by FROM publications ORDER BY period_start DESC, revision DESC').all());
def('publication', 'viewer', (rt, p) => {
  const r = rt.db.prepare('SELECT * FROM publications WHERE id = ?').get(str(p.id, 64)) as Row | undefined;
  if (!r) throw new Error('Not found');
  return { ...r, facts: JSON.parse(r.facts_json), snapshot: JSON.parse(r.snapshot_json), narrative: JSON.parse(r.narrative_json), model: r.model_json ? JSON.parse(r.model_json) : null };
});
def('preview', 'viewer', async (rt, p, user) => {
  const cadence = oneOf(p.cadence, ['weekly', 'daily'] as const);
  const per = periodFor(rt.site, cadence, date(p.anchor));
  const r = await publishPeriod(rt.db, rt.site, { cadence, periodStart: per.start, environment: rt.env, trigger: 'preview', actor: user.upn, ai: rt.app.ai, leases: rt.leases, holder: `desktop:${process.pid}` });
  return r;
});
def('runNow', 'manager', async (rt, p, user) => {
  const cadence = oneOf(p.cadence, ['weekly', 'daily'] as const);
  const per = periodFor(rt.site, cadence, date(p.anchor));
  const allowStale = p.allowStaleReason ? { approvedBy: user.upn, reason: str(p.allowStaleReason, 500) } : undefined;
  const { html: _h, ...rest } = (await publishPeriod(rt.db, rt.site, { cadence, periodStart: per.start, environment: rt.env, trigger: 'manual', actor: user.upn, ai: rt.app.ai, leases: rt.leases, holder: `desktop:${process.pid}`, allowStale })) as any;
  return rest;
});
def('runCycle', 'manager', async (rt) => runCycle(rt, { trigger: 'manual', holder: `desktop:${process.pid}` }));

def('calendar', 'viewer', (rt, p) => {
  const month = str(p.month, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Expected YYYY-MM');
  const from = `${month}-01`;
  const to = DateTime.fromISO(from).endOf('month').toISODate()!;
  return { days: dayStatuses(rt, from, to) };
});
def('range', 'viewer', (rt, p) => ({ days: dayStatuses(rt, date(p.from), date(p.to)) }));

function dayStatuses(rt: Runtime, from: string, to: string) {
  const slots = slotsForServiceRange(rt.site, from, to);
  const rows = rt.db.prepare("SELECT * FROM shift_reports WHERE service_date BETWEEN ? AND ?").all(from, to) as Row[];
  const reps: CoverageReport[] = rows.map((r) => { const s = toSnapReport(r); return { id: s.id, displayId: s.displayId, slotKey: s.slotKey, kind: s.kind, status: s.status, timeliness: s.timeliness as never, receivedAtUtc: s.receivedAtUtc, submittedAtUtc: s.submittedAtUtc, hasNotChecked: Object.values(s.checks).includes('not_checked') }; });
  const live = goLiveDate(rt.db, rt.site);
  const cov = computeCoverage(slots.filter((s) => live && s.serviceDate >= live), reps, new Date().toISOString());
  const exc = rt.db.prepare("SELECT DISTINCT o.slot_key, e.severity, e.kind, e.status FROM exception_occurrences o JOIN exceptions e ON e.id = o.exception_id WHERE o.slot_key != ''").all() as Row[];
  const byDay = new Map<string, any>();
  for (const s of cov.slots) {
    const d = byDay.get(s.slot.serviceDate) ?? { date: s.slot.serviceDate, slots: [] as any[] };
    const ex = exc.filter((e) => e.slot_key === s.slot.slotKey && e.kind === 'security');
    const updates = rows.filter((r) => r.slot_key === s.slot.slotKey && r.kind !== 'start_checklist').map((r) => ({ id: r.id, displayId: r.display_id, kind: r.kind, status: r.status }));
    d.slots.push({ slotKey: s.slot.slotKey, displayId: s.slot.displayId, shiftType: s.slot.shiftType, startLocal: s.slot.startLocal, endLocal: s.slot.endLocal, startUtc: s.slot.startUtc, status: s.status, canonicalReportId: s.canonicalReportId, canonicalDisplayId: s.canonicalDisplayId, claimants: s.claimantReportIds, incompleteInspection: s.incompleteInspection, securityIssues: ex.length, openIssues: ex.filter((e) => e.status !== 'resolved').length, updates, dstNote: s.slot.dstNote, overrideReason: s.slot.overrideReason });
    byDay.set(s.slot.serviceDate, d);
  }
  return [...byDay.values()];
}

def('search', 'viewer', (rt, p) => {
  const q = str(p.q, 80).trim().toUpperCase();
  if (q.length < 3) return { reports: [], exceptions: [], briefings: [] };
  const like = `%${q.replace(/[%_]/g, '')}%`;
  return {
    reports: rt.db.prepare('SELECT id, display_id, kind, status, service_date, shift_type, submitted_at_utc FROM shift_reports WHERE upper(display_id) LIKE ? ORDER BY display_id LIMIT 50').all(like),
    exceptions: rt.db.prepare('SELECT id, display_id, title, status, severity FROM exceptions WHERE upper(display_id) LIKE ? LIMIT 50').all(like),
    briefings: rt.db.prepare('SELECT id, summary_id, revision, state FROM publications WHERE upper(summary_id) LIKE ? ORDER BY revision DESC LIMIT 20').all(like),
  };
});
def('record', 'viewer', (rt, p) => {
  const d = recordDetail(rt.db, str(p.id, 80));
  if (!d) throw new Error('Record not found');
  const { raw_json, answers_json, ...intake } = d.intake;
  return { ...d, intake: { ...intake, answers: JSON.parse(answers_json), raw: JSON.parse(raw_json) }, printHtml: recordPrintHtml(rt.site, d, rt.env) };
});
def('exceptions', 'viewer', (rt, p) => {
  const status = p.status ? oneOf(p.status, ['open', 'acknowledged', 'in_progress', 'resolved', 'active', 'all'] as const) : 'active';
  const where = status === 'all' ? '1=1' : status === 'active' ? "status != 'resolved'" : 'status = ?';
  const args = ['all', 'active'].includes(status) ? [] : [status];
  const rows = rt.db.prepare(`SELECT * FROM exceptions WHERE ${where} ORDER BY CASE severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, first_seen_utc DESC`).all(...args) as Row[];
  const detailOf = (e: Row) => {
    const r = rt.db.prepare('SELECT r.normalized_json FROM exception_occurrences o JOIN shift_reports r ON r.id = o.report_id WHERE o.exception_id = ? ORDER BY o.occurred_utc LIMIT 1').get(e.id) as Row | undefined;
    if (!r) return null;
    try {
      const n = JSON.parse(r.normalized_json);
      const d: string | undefined = n.discrepancy?.details ?? n.discrepancy?.skippedExplanation ?? n.update?.text;
      if (!d) return null;
      const lines = d.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
      return ((e.check_key && lines.find((l: string) => l.toLowerCase().startsWith(`${e.check_key}:`))) || lines[0]).replace(/^[a-z_]+:\s*/i, '');
    } catch { return null; }
  };
  return rows.map((e) => ({
    ...e,
    detail: detailOf(e),
    occurrences: rt.db.prepare('SELECT o.*, r.display_id FROM exception_occurrences o LEFT JOIN shift_reports r ON r.id = o.report_id WHERE exception_id = ? ORDER BY occurred_utc').all(e.id),
    events: rt.db.prepare('SELECT * FROM exception_events WHERE exception_id = ? ORDER BY id').all(e.id),
    notifications: rt.db.prepare('SELECT id, notification_key, channel, state, attempts, last_error, updated_at_utc FROM notification_outbox WHERE exception_id = ?').all(e.id),
  }));
});
def('exceptionAction', 'manager', (rt, p, user) => {
  const action = oneOf(p.action, ['acknowledge', 'assign', 'progress', 'resolve', 'reopen'] as const);
  const actor = rt.app.operatorName?.trim() || user.name;
  const payload = { owner: p.owner ? str(p.owner, 120) : undefined, dueDate: p.dueDate ? date(p.dueDate) : undefined, note: p.note ? str(p.note, 2000) : undefined, evidence: p.evidence ? str(p.evidence, 500) : undefined };
  const at = new Date().toISOString();
  exceptionAction(rt.db, str(p.id, 64), action, actor, payload, () => at);
  // Shared with the other paired computers (sent now; retried on the next sync if offline).
  recordLocalAction(rt, str(p.id, 64), { action, actor, at, payload });
  void syncActions(rt).catch(() => undefined);
  return { ok: true };
});
def('reviewQueue', 'viewer', (rt) => ({
  reports: rt.db.prepare("SELECT id, display_id, kind, status, status_reason, slot_key, shift_type, shift_start_date, service_date, submitted_at_utc, responder_upn, normalized_json, parent_report_id FROM shift_reports WHERE status IN ('needs_review','duplicate_review','pending_link') ORDER BY submitted_at_utc DESC").all().map((r: any) => ({ ...r, issues: JSON.parse(r.normalized_json).issues, normalized_json: undefined, correction: JSON.parse(r.normalized_json).correction })),
  collisions: rt.db.prepare("SELECT * FROM slot_collisions WHERE state = 'open'").all(),
}));
def('resolveCollision', 'manager', (rt, p, user) => { resolveCollision(rt.db, str(p.slotKey, 120), str(p.reportId, 64), str(p.rationale, 1000), user.upn); return { ok: true }; });
def('acceptReport', 'manager', (rt, p, user) => { acceptReport(rt.db, rt.site, str(p.reportId, 64), user.upn, str(p.rationale, 1000), p.slotKey ? str(p.slotKey, 120) : undefined); return { ok: true }; });
def('candidateSlots', 'viewer', (rt, p) => slotsForServiceRange(rt.site, addDays(date(p.date), -1), addDays(date(p.date), 1)).filter((s) => !s.cancelled).map((s) => ({ slotKey: s.slotKey, displayId: s.displayId, shiftType: s.shiftType, startLocal: s.startLocal })));
def('applyCorrection', 'manager', (rt, p, user) => {
  const checks = Array.isArray(p.checks) ? p.checks.map((c: any) => ({ key: oneOf(c.key, CHECKS.map((x) => x.key)), status: oneOf(c.status, ['good', 'issue_found', 'not_applicable', 'not_checked'] as const) })) : [];
  return applyCorrection(rt.db, rt.site, p.correctionReportId ? str(p.correctionReportId, 64) : null, str(p.parentReportId, 64), { checks, shiftStartDate: p.shiftStartDate ? date(p.shiftStartDate) : undefined, shiftType: p.shiftType ? oneOf(p.shiftType, SHIFT_TYPES.map((s) => s.code)) : undefined }, user.upn, str(p.rationale, 1000));
});
def('outbox', 'viewer', (rt) => rt.db.prepare('SELECT n.id, n.notification_key, n.channel, n.state, n.attempts, n.last_error, n.created_at_utc, n.updated_at_utc, e.display_id FROM notification_outbox n LEFT JOIN exceptions e ON e.id = n.exception_id ORDER BY n.created_at_utc DESC LIMIT 200').all());
def('reconcileNotification', 'manager', (rt, p, user) => { reconcileNotification(rt.db, str(p.id, 64), oneOf(p.decision, ['mark_delivered', 'retry'] as const), user.upn, str(p.note, 500)); return { ok: true }; });
def('audit', 'manager', (rt, p) => rt.db.prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT ?').all(Math.min(Number(p.limit) || 200, 1000)));

def('setup', 'viewer', async (rt, _p, _u, host) => {
  const t = today(rt);
  const formUrl = formUrlOf(rt);
  return {
    environment: rt.env, dataDir: rt.dir, app: rt.app,
    site: rt.site, rosterCheck: validateContinuity(slotsForServiceRange(rt.site, t, addDays(t, 27))), weekSlots: slotsForServiceRange(rt.site, weekStartFor(t, rt.site.schedule.weekStartsOn), addDays(weekStartFor(t, rt.site.schedule.weekStartsOn), 6)).length,
    counts: (() => { const c = Number((rt.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as Row).c); const im = rt.db.prepare("SELECT COUNT(*) c, MAX(at_utc) m FROM audit_events WHERE action = 'forms_import'").get() as Row; return { records: c, imports: Number(im.c), lastImportUtc: im.m ?? null }; })(),
    lastRecordUtc: ((rt.db.prepare('SELECT MAX(received_at_utc) m FROM intake_records').get() as Row).m as string | null) ?? null,
    ai: await aiHealth(rt.app.ai), aiDiag: await aiDiagnosis(rt), health: health(rt), formUrl, relay: relayInfo(rt, host), archive: archiveState(rt), outputFolder: rt.app.output?.folder || rt.defaultOutputDir || null, formsFolder: formsFolder(rt), formFilesCount: Number((rt.db.prepare('SELECT COUNT(*) c FROM form_files').get() as Row).c), formsTotal: Number((rt.db.prepare('SELECT COUNT(*) c FROM shift_reports').get() as Row).c), lastAiSuccess: lastAiSuccess(rt), aiTest: getJson(rt.db, 'worker_state', 'ai_test', null),
    qr: formUrl ? await QRCode.toDataURL(formUrl, { errorCorrectionLevel: 'M', margin: 2, width: 320 }) : null,
    nextWeeklyRunUtc: scheduledRunUtc(rt.site, weekStartFor(t, rt.site.schedule.weekStartsOn)),
  };
});
def('aiCheck', 'viewer', (rt) => aiDiagnosis(rt));
/** Asks the LOCAL Ollama to download the approved model. Ollama itself does the download; this app never talks to the internet. */
def('aiPull', 'admin', async (rt, _p, user) => {
  assertLocalOnly(rt.app.ai);
  const res = await fetch(`${rt.app.ai.baseUrl}/api/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: rt.app.ai.model, stream: false }), signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok) throw new Error(`Ollama could not download the model (HTTP ${res.status}). Check the internet connection, then try again.`);
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'ai_model_pull', 'ai', rt.app.ai.model, '{}');
  return aiDiagnosis(rt);
});
/** Runs one real narration of the current week and reports mode, latency and any fallback reason. Publishes nothing. */
def('aiTest', 'manager', async (rt, _p, user) => {
  const t0 = Date.now();
  const per = periodFor(rt.site, 'weekly', today(rt));
  const r: any = await publishPeriod(rt.db, rt.site, { cadence: 'weekly', periodStart: per.start, environment: rt.env, trigger: 'preview', actor: user.upn, ai: rt.app.ai, leases: rt.leases, holder: `desktop:${process.pid}` });
  const res = { atUtc: new Date().toISOString(), mode: r.narrative?.mode ?? 'deterministic', fallbackReason: r.narrative?.fallbackReason ?? null, model: r.narrative?.model ?? null, millis: Date.now() - t0, hadRecords: r.status !== 'refused' };
  setJson(rt.db, 'worker_state', 'ai_test', res);
  return res;
});
def('saveSettings', 'admin', (rt, p, user) => {
  const a = structuredClone(rt.app);
  if (p.aiEnabled !== undefined) a.ai.enabled = !!p.aiEnabled;
  if (p.aiModel !== undefined) { const m = str(p.aiModel, 80); if (!a.ai.approvedModels.includes(m)) throw new Error('Model is not on the approved list'); a.ai.model = m; }
  if (p.formUrl !== undefined) { const u = str(p.formUrl, 500).trim(); if (u && !/^https:\/\/(forms\.office\.com|forms\.microsoft\.com|forms\.cloud\.microsoft)\//i.test(u) && rt.env === 'dsv') throw new Error('Paste the Microsoft Forms link (it starts with https://forms.office.com/ or https://forms.cloud.microsoft/).'); a.intake.formUrl = u; }
  if (p.postLabel !== undefined) a.intake.postLabel = str(p.postLabel, 120);
  if (p.operatorName !== undefined) a.operatorName = str(p.operatorName, 80).trim();
  if (p.exportTimeZone !== undefined) { const z = str(p.exportTimeZone, 60); if (!DateTime.local().setZone(z).isValid) throw new Error('Unknown time zone'); a.forms.exportTimeZone = z; }
  if (p.lanPreview !== undefined) { if (rt.env !== 'demo') throw new Error('LAN preview is a demo-only development option'); a.intake.lanPreview = !!p.lanPreview; }
  rt.saveApp(a, user.upn);
  return { ok: true };
});
def('saveEmail', 'admin', (rt, p, user) => {
  const a = structuredClone(rt.app);
  const e = { ...emailConfig(rt) };
  const addr = (v: unknown) => { const t = str(v, 500).trim(); if (t && recipients(t).length !== t.split(/[;,\s]+/).filter(Boolean).length) throw new Error('Check the email address(es).'); return t; };
  if (p.to !== undefined) e.to = addr(p.to);
  if (p.supervisorTo !== undefined) e.supervisorTo = addr(p.supervisorTo);
  for (const k of Object.keys(EMAIL_KINDS) as (keyof typeof EMAIL_KINDS)[]) if (p[k] !== undefined) e[k] = !!p[k];
  if (p.enabled !== undefined) {
    if (p.enabled && !recipients(e.to).length && !recipients(e.supervisorTo).length) throw new Error('Add a recipient first.');
    if (p.enabled && !e.enabled) e.enabledAtUtc = new Date().toISOString();
    e.enabled = !!p.enabled;
  }
  if (p.handoverTime !== undefined) { const t = str(p.handoverTime, 5); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new Error('Use HH:MM, e.g. 06:00'); a.handover = { time: t }; }
  a.email = e; rt.saveApp(a, user.upn);
  return emailStatus(rt);
});
def('emailStatus', 'viewer', (rt) => ({ ...emailStatus(rt), handoverTime: rt.app.handover?.time ?? '06:00' }));
def('handover', 'viewer', (rt) => getHandover(rt.db));
def('saveSite', 'admin', (rt, p, user) => {
  const s = p.site as SiteConfig;
  if (!s || !Array.isArray(s.roster) || !s.roster.length) throw new Error('Invalid site configuration');
  for (const r of s.roster) for (const sh of r.shifts) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sh.start) || !(sh.durationMinutes > 0 && sh.durationMinutes <= 24 * 60)) throw new Error(`Invalid shift ${sh.type}`);
    if (!sh.startWeekdays.every((d) => d >= 1 && d <= 7)) throw new Error('Invalid weekday');
  }
  slotsForServiceRange(s, today(rt), addDays(today(rt), 7)); // throws if unusable
  rt.saveSite({ ...s, configVersion: `cfg-${DateTime.now().toFormat('yyyyLLdd-HHmm')}` }, user.upn);
  return { ok: true, continuity: validateContinuity(slotsForServiceRange(s, today(rt), addDays(today(rt), 27))) };
});

def('relaySave', 'admin', (rt, p, user, host) => {
  const base = str(p.baseUrl ?? '', 300).trim();
  const a = structuredClone(rt.app);
  a.relay.baseUrl = base ? checkBaseUrl(normalizeBaseUrl(base)) : '';
  a.sync.source = 'relay';
  rt.saveApp(a, user.upn);
  if (typeof p.token === 'string' && p.token.trim()) {
    const t = p.token.trim();
    if (t.length < 24) throw new Error('The feed key is too short (use at least 24 characters).');
    host.setRelayToken(t);
    rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'relay_key_saved', 'settings', 'relay', '{}');
  }
  return relayInfo(rt, host);
});
def('relayPair', 'admin', async (rt, p, user, host) => {
  const base = checkBaseUrl(normalizeBaseUrl(str(p.baseUrl, 300)));
  const code = str(p.code, 40).trim();
  if (!code) throw new Error('Enter the pairing code.');
  const n = Number((rt.db.prepare('SELECT COUNT(*) c FROM intake_records').get() as Row).c);
  if (n > 0 && rt.app.relay.baseUrl && normalizeBaseUrl(rt.app.relay.baseUrl) !== base) throw new Error(`This archive already holds ${n} record(s) from ${rt.app.relay.label ?? rt.app.relay.baseUrl}. To keep pilot and live records apart: Export archive, then Setup → Clear all records, then pair the new form.`);
  if (host.canStoreSecrets && !host.canStoreSecrets()) throw new Error('This computer has no secure key storage available, so it cannot be paired. (On macOS and Windows this is always available; check that you are logged in normally.)');
  let r: Awaited<ReturnType<typeof pairRelay>>;
  try { r = await pairRelay({ baseUrl: base, code, label: `${os.hostname()} (${process.platform})` }); }
  catch (e) { throw new Error(pairingHelp((e as Error).message)); }
  const t = await testRelay({ baseUrl: base, token: r.key });
  if (!t.ok) throw new Error('Paired, but the feed test failed: ' + t.steps.map((s) => s.detail).join('; '));
  host.setRelayToken(r.key);
  const a = structuredClone(rt.app);
  a.relay = { baseUrl: base, label: t.label ?? r.label, pairedAtUtc: new Date().toISOString() }; a.sync.source = 'relay';
  rt.saveApp(a, user.upn);
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'relay_paired', 'settings', 'relay', JSON.stringify({ baseUrl: base, label: a.relay.label }));
  void runCycle(rt, { trigger: 'manual', holder: `desktop:${process.pid}` }).catch(() => { /* The scheduled cycle will retry. */ });
  return { ...relayInfo(rt, host), steps: t.steps };
});
/** Turns the relay's answer into what to do next, in plain words. */
function pairingHelp(msg: string): string {
  if (/already used/i.test(msg)) return 'That pairing code was already used — each code works only once. If this computer already shows "Connected", nothing more is needed. Otherwise ask the form owner for a new code (they run "npm run relay:pair-code") and enter it here.';
  if (/expired/i.test(msg)) return 'That pairing code has expired (codes last from 5 minutes up to 24 hours). Ask the form owner for a new code and enter it within its time limit.';
  if (/not valid/i.test(msg)) return 'That pairing code was not recognised. Check it letter by letter — it is 10 letters and numbers like ABCDE-12345 (there is no I, L, O or U). Make sure the form address matches the form the code was made for.';
  if (/too many/i.test(msg)) return 'Too many wrong codes were tried from this network. Wait an hour, then enter a fresh code.';
  if (/reach|unreachable|ENOTFOUND|fetch failed/i.test(msg)) return `Could not reach the form address. Check the address (it starts with https://) and the internet connection. (${msg.slice(0, 120)})`;
  return msg;
}
def('chooseOutputFolder', 'admin', async (rt, _p, user, host) => {
  const d = await host.pickFolder?.();
  if (!d) return { folder: rt.app.output.folder || rt.defaultOutputDir || null, cancelled: true };
  const a = structuredClone(rt.app); a.output = { ...a.output, folder: d }; rt.saveApp(a, user.upn);
  return { folder: d };
});
def('openOutputFolder', 'viewer', async (rt, _p, _u, host) => { const d = rt.app.output.folder || rt.defaultOutputDir; if (!d) throw new Error('No folder configured.'); fs.mkdirSync(d, { recursive: true }); await host.openPath?.(d); return { ok: true }; });
def('chooseFormsFolder', 'admin', async (rt, _p, user, host) => {
  const d = await host.pickFolder?.();
  if (!d) return { folder: formsFolder(rt), cancelled: true };
  const a = structuredClone(rt.app); a.output = { ...a.output, formsFolder: d }; rt.saveApp(a, user.upn);
  // Write every form into the new folder too, so it is complete on its own.
  rt.db.exec('DELETE FROM form_files');
  void saveFormFiles(rt, { limit: 500 });
  return { folder: d };
});
def('openFormsFolder', 'viewer', async (rt, _p, _u, host) => { const d = formsFolder(rt); if (!d) throw new Error('No folder configured.'); fs.mkdirSync(d, { recursive: true }); await host.openPath?.(d); return { ok: true }; });
def('relayTest', 'admin', async (rt, p, _u, host) => {
  const base = str(p.baseUrl ?? rt.app.relay.baseUrl, 300);
  const token = typeof p.token === 'string' && p.token.trim() ? p.token.trim() : rt.relayToken();
  return testRelay({ baseUrl: normalizeBaseUrl(base), token });
});
def('openForm', 'viewer', async (rt, _p, _u, host) => { const u = formUrlOf(rt); if (!u) throw new Error('Set up the hosted form first.'); await host.openExternal(u); return { ok: true }; });
def('qr', 'viewer', async (rt) => { const u = formUrlOf(rt); return { url: u || null, qr: u ? await QRCode.toDataURL(u, { errorCorrectionLevel: 'M', margin: 2, width: 320 }) : null }; });
def('copyText', 'viewer', (_rt, p, _u, host) => { host.copyText(str(p.text, 2000)); return { ok: true }; });
def('liveBriefing', 'viewer', (rt, p) => { const l = getLive(rt.db, oneOf(p.kind, ['daily', 'weekToDate'] as const)); if (!l) throw new Error('No live briefing yet — it appears after the first submission arrives.'); return l; });
// Ask answers straight from the records, instantly. Local AI (Ollama) is not used here: on a laptop CPU it
// took minutes per question and only reworded what was already computed.
def('ask', 'viewer', async (rt, p) => ask(rt.db, rt.site, { question: str(p.question, 500), context: p.context && typeof p.context === 'object' ? sanitizeContext(p.context) : {}, ai: { ...rt.app.ai, enabled: false } }));
def('exportArchive', 'manager', async (rt, _p, user, host) => {
  const at = new Date().toISOString();
  const saved = await host.saveFile(`DSV-${rt.site.siteId}-archive-${at.slice(0, 10)}.json`, archiveJson(rt.db, { site: rt.site.siteId, app: APP_VERSION, exportedAtUtc: at }), [{ name: 'JSON archive', extensions: ['json'] }]);
  if (saved) rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(at, user.upn, 'export_archive', 'export', saved.split(/[\\/]/).pop()!, '{}');
  return { saved };
});
def('backgroundStatus', 'viewer', async (_rt, _p, _u, host) => (host.background ? host.background.status() : { installed: false, supported: false, detail: 'Not available in this build.' }));
def('backgroundInstall', 'admin', async (_rt, _p, _u, host) => { if (!host.background) throw new Error('Not available in this build.'); return host.background.install(); });
def('backgroundRemove', 'admin', async (_rt, _p, _u, host) => { if (!host.background) throw new Error('Not available in this build.'); return host.background.remove(); });
def('export', 'manager', async (rt, p, user, host) => {
  const kind = oneOf(p.kind, ['audit', 'exceptions', 'briefingPdf', 'briefingHtml', 'recordPdf'] as const);
  let res: string | null = null;
  if (kind === 'audit') { const from = date(p.from), to = date(p.to); res = await host.saveFile(`DSV-${rt.site.siteId}-audit-${from}_${to}.csv`, auditScopeCsv(rt.db, rt.site, from, to, new Date().toISOString(), rt.env), [{ name: 'CSV', extensions: ['csv'] }]); }
  if (kind === 'exceptions') res = await host.saveFile(`DSV-${rt.site.siteId}-exceptions.csv`, exceptionsCsv(rt.db, rt.site), [{ name: 'CSV', extensions: ['csv'] }]);
  if (kind === 'briefingPdf' || kind === 'briefingHtml') {
    const r = rt.db.prepare('SELECT summary_id, revision, html FROM publications WHERE id = ?').get(str(p.id, 64)) as Row;
    if (!r) throw new Error('Not found');
    res = kind === 'briefingPdf' ? await host.saveFile(`${r.summary_id}-rev${r.revision}.pdf`, await host.pdfFromHtml(r.html), [{ name: 'PDF', extensions: ['pdf'] }]) : await host.saveFile(`${r.summary_id}-rev${r.revision}.html`, r.html, [{ name: 'HTML', extensions: ['html'] }]);
  }
  if (kind === 'recordPdf') { const d = recordDetail(rt.db, str(p.id, 80)); if (!d) throw new Error('Not found'); res = await host.saveFile(`${d.report.display_id}-rev${d.report.revision}.pdf`, await host.pdfFromHtml(recordPrintHtml(rt.site, d, rt.env)), [{ name: 'PDF', extensions: ['pdf'] }]); }
  if (res) rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, `export_${kind}`, 'export', res.split(/[\\/]/).pop()!, JSON.stringify(p));
  return { saved: res };
});
/** Export PDF for the live Today / Week to date briefing (the same HTML shown in the app). */
def('exportLivePdf', 'viewer', async (rt, p, user, host) => {
  const kind = oneOf(p.kind, ['daily', 'weekToDate'] as const);
  const l = getLive(rt.db, kind);
  if (!l) throw new Error('This briefing has not been built yet — it appears after the first submission arrives.');
  const name = `${l.facts?.identification.summaryId ?? `DSV-${rt.site.siteId}-${kind}-${l.periodStart}`}-${kind === 'daily' ? 'today' : 'week-to-date'}-${l.generatedAtUtc.slice(0, 16).replace(/[:T]/g, '')}.pdf`;
  const res = await host.saveFile(name, await host.pdfFromHtml(l.html), [{ name: 'PDF', extensions: ['pdf'] }]);
  if (res) rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'export_live_pdf', 'export', res.split(/[\\/]/).pop()!, JSON.stringify({ kind }));
  return { saved: res };
});
/** Where a display ID points: a shift record, an issue, or (for a missing shift) the scheduled slot. */
def('resolveRef', 'viewer', (rt, p) => {
  const id = str(p.id, 80).trim();
  const r = rt.db.prepare('SELECT id FROM shift_reports WHERE id = ? OR upper(display_id) = upper(?)').get(id, id) as Row | undefined;
  if (r) return { kind: 'report', id: r.id };
  const e = rt.db.prepare('SELECT display_id FROM exceptions WHERE upper(display_id) = upper(?)').get(id) as Row | undefined;
  if (e) return { kind: 'exception', id: e.display_id };
  const m = /^[A-Z]+-[A-Z]+-(\d{4})(\d{2})(\d{2})-\d{2}$/i.exec(id);
  if (m) { const d = `${m[1]}-${m[2]}-${m[3]}`; const s = slotsForServiceRange(rt.site, d, d).find((x) => x.displayId.toUpperCase() === id.toUpperCase()); if (s) return { kind: 'slot', id: s.slotKey }; }
  return { kind: 'none', id };
});
def('signagePdf', 'admin', async (rt, _p, _u, host) => {
  const url = formUrlOf(rt);
  if (!url) throw new Error('Set up the hosted form first (Setup → Hosted form).');
  const html = await signageHtml(url, rt.app.intake.postLabel, rt.env === 'demo');
  return { saved: await host.saveFile(`DSV-${rt.site.siteId}-guard-QR-sign.pdf`, await host.pdfFromHtml(html), [{ name: 'PDF', extensions: ['pdf'] }]) };
});
/**
 * Import Forms Responses: reads a Microsoft Forms export (.xlsx, or .csv), keeps a verbatim copy of the file,
 * stores every original row with its record, and ingests idempotently. Re-importing the same or an overlapping
 * export never creates duplicates. A response ID that reappears with a different completion time is reported.
 */
def('importFormsResponses', 'manager', async (rt, p, user, host) => {
  const f = typeof p.file === 'string' && p.file ? p.file : await host.pickFile([{ name: 'Microsoft Forms responses (Excel)', extensions: ['xlsx', 'csv'] }]);
  if (!f) return { cancelled: true };
  const r = readFormsExport(f, { environment: rt.env, formLabel: rt.app.forms.formLabel, exportTimeZone: rt.app.forms.exportTimeZone });
  const dir = path.join(rt.dir, 'imports');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archived = path.join(dir, `${stamp}-${r.sha256.slice(0, 8)}-${path.basename(f).replace(/[^\w.-]/g, '_')}`);
  fs.writeFileSync(archived, r.bytes, { mode: 0o600 });
  let ingested = 0, duplicates = 0, needsReview = 0;
  const conflicts: string[] = [];
  for (const e of r.envelopes) {
    const prior = rt.db.prepare('SELECT submitted_at_utc FROM intake_records WHERE idempotency_key = ?').get(idempotencyKeyFor(e)) as Row | undefined;
    if (prior && prior.submitted_at_utc !== e.submittedAt.utc) conflicts.push(`Response ${e.responseId}: completion time differs from the earlier import (kept the original).`);
    const res = ingest(rt.db, rt.site, e);
    if (res.duplicateDelivery) duplicates++; else { ingested++; if (res.status === 'needs_review' || res.status === 'duplicate_review') needsReview++; }
  }
  const coverage = rt.db.prepare('SELECT MIN(service_date) a, MAX(service_date) b FROM shift_reports').get() as Row;
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'forms_import', 'import', path.basename(f), JSON.stringify({ sha256: r.sha256, rows: r.rowCount, ingested, duplicates, conflicts: conflicts.length, errors: r.errors.length, archived: path.basename(archived) }));
  return { file: path.basename(f), rows: r.rowCount, ingested, duplicates, needsReview, conflicts, errors: r.errors.slice(0, 50), unknownColumns: r.unknownColumns, archivedAs: archived, archiveRange: { from: coverage.a ?? null, to: coverage.b ?? null } };
});
def('importHistory', 'viewer', (rt) => rt.db.prepare("SELECT at_utc, actor, entity_id AS file, details_json FROM audit_events WHERE action = 'forms_import' ORDER BY id DESC LIMIT 30").all().map((r: any) => ({ at: r.at_utc, file: r.file, ...JSON.parse(r.details_json) })));
/** One click: publish (or revise) the weekly briefing for the week containing `anchor` and save it as a PDF anyone can open. */
def('weeklyPdf', 'manager', async (rt, p, user, host) => {
  const per = periodFor(rt.site, 'weekly', date(p.anchor));
  const hasData = !!rt.db.prepare('SELECT 1 FROM intake_records LIMIT 1').get();
  if (!hasData) return { status: 'refused', reason: 'Nothing has been imported yet.' };
  const common = { cadence: 'weekly' as const, periodStart: per.start, environment: rt.env, actor: user.upn, ai: rt.app.ai, leases: rt.leases, holder: `desktop:${process.pid}` };
  let r: any = await publishPeriod(rt.db, rt.site, { ...common, trigger: 'manual' });
  let name: string, html: string, mode: string, revision: number | null = null, draft = false;
  if (r.status === 'not_due') {
    // The week is not finished: produce a clearly labelled PREVIEW, never a published revision.
    r = await publishPeriod(rt.db, rt.site, { ...common, trigger: 'preview' });
    html = r.html; mode = r.narrative?.mode ?? 'deterministic'; name = `${r.summaryId}-PREVIEW.pdf`; draft = true;
  } else {
    if (r.status === 'refused') return { status: 'refused', reason: r.reason };
    const pub = rt.db.prepare("SELECT summary_id, revision, html, mode FROM publications WHERE cadence='weekly' AND period_start = ? ORDER BY revision DESC LIMIT 1").get(per.start) as Row | undefined;
    if (!pub) return { status: r.status, reason: r.reason ?? 'No briefing was produced.' };
    html = pub.html; mode = pub.mode; revision = pub.revision; name = `${pub.summary_id}-rev${pub.revision}.pdf`;
  }
  const saved = await host.saveFile(name, await host.pdfFromHtml(html), [{ name: 'PDF', extensions: ['pdf'] }]);
  if (saved) rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'export_briefingPdf', 'export', name, JSON.stringify({ mode, draft }));
  return { status: draft ? 'preview' : r.status, summaryId: r.summaryId, revision, mode, saved, draft, periodStart: per.start };
});
/** Deletes all imported records/briefings (not settings). For clearing test submissions. Requires the typed word RESET. */
def('resetArchive', 'admin', (rt, p, _u, host) => {
  if (p.confirm !== 'RESET') throw new Error('Type RESET to confirm.');
  host.resetAndRelaunch(rt);
  return { ok: true };
});
def('confirmShiftTimes', 'admin', (rt, p, user) => {
  const site = structuredClone(rt.site);
  const cur = site.roster[site.roster.length - 1];
  const times = p.times as Record<string, { start: string; durationMinutes: number }>;
  for (const sh of cur.shifts) {
    const t = times?.[sh.type];
    if (!t) continue;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t.start) || !(t.durationMinutes >= 60 && t.durationMinutes <= 24 * 60)) throw new Error(`Invalid time for ${sh.label}`);
    sh.start = t.start; sh.durationMinutes = t.durationMinutes;
  }
  slotsForServiceRange(site, today(rt), addDays(today(rt), 7));
  const issues = validateContinuity(slotsForServiceRange(site, today(rt), addDays(today(rt), 27)));
  if (issues.length && !p.acceptGaps) return { ok: false, issues };
  cur.exampleTimes = false; cur.version = cur.version.replace(/-EXAMPLE$/, '') + '-CONFIRMED';
  rt.saveSite({ ...site, configVersion: `cfg-${DateTime.now().toFormat('yyyyLLdd-HHmm')}` }, user.upn);
  return { ok: true, issues };
});
def('demoSeed', 'admin', async (rt) => { if (rt.env !== 'demo') throw new Error('Demo only'); const r = seedDemo(rt); const c = await runCycle(rt, { trigger: 'manual' }); return { ...r, publications: c.publications }; });

export const API_METHODS = Object.keys(M);

export async function callApi(rt: Runtime, user: User, host: HostServices, method: unknown, params: unknown) {
  if (typeof method !== 'string' || !(method in M)) throw new Error('Unknown method');
  const m = M[method];
  const rank: Record<Role, number> = { viewer: 0, manager: 1, admin: 2 };
  const userRank = Math.max(...user.roles.map((r) => rank[r]), -1);
  if (userRank < rank[m.role]) throw new Error(`Your role does not allow "${method}" (needs ${m.role}).`);
  const p = params && typeof params === 'object' ? params : {};
  return m.fn(rt, p, user, host);
}

export async function signageHtml(url: string, postLabel: string, demo: boolean): Promise<string> {
  const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 900 });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page{size:Letter;margin:0}body{font-family:"Segoe UI",Helvetica,Arial,sans-serif;text-align:center;color:#111;margin:0;padding:0 0.5in 0.35in}
.band{background:${BRAND.navy};display:flex;justify-content:center;margin:0 -0.5in}.t{font-size:30px;font-weight:800;margin:10px 0 4px}
.s{font-size:20px;margin:4px 0 14px}img.qr{width:4.4in;height:4.4in;image-rendering:pixelated}.steps{font-size:19px;text-align:left;display:inline-block;margin:10px 0}
.url{font:600 18px/1.3 Consolas,Menlo,monospace;word-break:break-all;border:2px solid ${BRAND.navy};padding:8px 10px;margin:10px auto;max-width:6.8in}
.post{font-size:16px;margin-top:8px}.demo{background:#fff3cd;border:3px solid #b58900;font-weight:800;padding:6px;font-size:18px}.f{font-size:12px;color:#444;margin-top:10px}.urgent{border:4px solid #b00020;color:#b00020;font-weight:800;font-size:22px;padding:10px 14px;margin:14px auto 0;max-width:6.8in}</style></head><body>
${demo ? '<div class="demo">SYNTHETIC DEMO SIGN — not for posting at a DSV site</div>' : ''}
<div class="band">${logoBlock('white', 154)}</div><div class="t">Daily Shift Security Checklist</div><div class="s">Scan at the start of every shift — weekdays and weekends</div>
<img class="qr" alt="QR code for the guard checklist" src="${qr}">
<div class="steps"><ol><li>Open your phone camera and scan the code.</li><li>Type your name or employee ID.</li><li>Choose <b>End-of-shift checklist</b>, or add an update / correction later.</li></ol></div>
<div class="url">${esc(url)}</div>
<div class="post">Post: ${esc(postLabel)}</div>
<div class="urgent">URGENT ISSUE? Call or radio your supervisor RIGHT NOW. This form is read later by managers and is not an alarm.</div>
<div class="f">This code contains only the link above.</div>
</body></html>`;
}
