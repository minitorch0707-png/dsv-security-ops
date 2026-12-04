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
import { acceptReport, applyCorrection, exceptionAction, resolveCollision, ingest } from '../store/pipeline';
import { goLiveDate, snapshotAndFacts, toSnapReport } from '../store/snapshot';
import { publishPeriod, scheduledRunUtc } from '../store/publish';
import { auditScopeCsv, exceptionsCsv, recordDetail, recordPrintHtml } from '../store/exports';
import { reconcileNotification } from '../adapters/notify/outbox';
import { readImportFile } from '../adapters/import/import';
import { health, runCycle } from '../worker/jobs';
import { seedDemo } from '../worker/seed';
import type { Runtime } from '../worker/runtime';
import type { SiteConfig } from '../core/config';

type Row = Record<string, any>;
export type Role = 'viewer' | 'manager' | 'admin';
export type User = { upn: string; name: string; roles: Role[]; source: 'demo_local_operator' | 'entra' | 'unsigned' };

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
  relaunch(env: 'demo' | 'dsv'): void;
  demoIntakeUrl(): string | null;
};

type Handler = (rt: Runtime, p: any, user: User, host: HostServices) => unknown;
const M: Record<string, { role: Role; fn: Handler }> = {};
const def = (name: string, role: Role, fn: Handler) => { M[name] = { role, fn }; };

export async function aiDiagnosis(rt: Runtime, installed: boolean | null = ollamaInstalled()): Promise<AiDiagnosis> {
  const h = await aiHealth(rt.app.ai);
  const row = rt.db.prepare('SELECT narrative_json, generated_at_utc FROM publications ORDER BY generated_at_utc DESC LIMIT 1').get() as Row | undefined;
  let last: { mode: string; fallbackReason?: string | null; at?: string | null } | null = null;
  if (row) { try { const n = JSON.parse(row.narrative_json); last = { mode: n.mode, fallbackReason: n.fallbackReason ?? null, at: row.generated_at_utc }; } catch { /* ignore */ } }
  return diagnoseAi(h, rt.app.ai, installed, last);
}

const today = (rt: Runtime) => DateTime.now().setZone(rt.site.timeZone).toISODate()!;

def('whoami', 'viewer', (rt, _p, user) => ({ user, environment: rt.env, site: { id: rt.site.siteId, name: rt.site.displayName, zone: rt.site.timeZone }, formSchemaVersion: FORM_SCHEMA_VERSION, checks: CHECKS.map((c) => ({ key: c.key, label: c.label })), shiftTypes: SHIFT_TYPES }));

def('overview', 'viewer', async (rt) => {
  const t = today(rt);
  const curWeek = weekStartFor(t, rt.site.schedule.weekStartsOn);
  const lastWeek = addDays(curWeek, -7);
  const pub = rt.db.prepare("SELECT id, summary_id, revision, generated_at_utc, state, mode, period_start, facts_json, html FROM publications WHERE cadence='weekly' ORDER BY period_start DESC, revision DESC LIMIT 1").get() as Row | undefined;
  const live = snapshotAndFacts(rt.db, rt.site, 'weekly', curWeek, new Date().toISOString(), rt.env);
  const urgent = rt.db.prepare("SELECT id, display_id, title, severity, status, category, first_seen_utc, owner FROM exceptions WHERE urgent = 1 AND status != 'resolved' ORDER BY first_seen_utc DESC").all();
  const review = Number((rt.db.prepare("SELECT COUNT(*) c FROM shift_reports WHERE status IN ('needs_review','duplicate_review')").get() as Row).c);
  return {
    environment: rt.env, health: health(rt), ai: await aiHealth(rt.app.ai), aiDiag: await aiDiagnosis(rt),
    briefing: pub ? { id: pub.id, summaryId: pub.summary_id, revision: pub.revision, generatedAtUtc: pub.generated_at_utc, state: pub.state, mode: pub.mode, periodStart: pub.period_start, facts: JSON.parse(pub.facts_json), html: pub.html } : null,
    expectedBriefing: (() => { const due = scheduledRunUtc(rt.site, lastWeek); const p = new Date().toISOString() < due ? lastWeek : curWeek; return { periodStart: p, scheduledUtc: scheduledRunUtc(rt.site, p) }; })(),
    goLive: goLiveDate(rt.db, rt.site),
    currentWeek: { periodStart: curWeek, facts: live.facts },
    urgent, reviewCount: review, formUrl: rt.app.intake.formUrl || null, demoIntakeUrl: null,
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
  return rows.map((e) => ({
    ...e,
    occurrences: rt.db.prepare('SELECT o.*, r.display_id FROM exception_occurrences o LEFT JOIN shift_reports r ON r.id = o.report_id WHERE exception_id = ? ORDER BY occurred_utc').all(e.id),
    events: rt.db.prepare('SELECT * FROM exception_events WHERE exception_id = ? ORDER BY id').all(e.id),
    notifications: rt.db.prepare('SELECT id, notification_key, channel, state, attempts, last_error, updated_at_utc FROM notification_outbox WHERE exception_id = ?').all(e.id),
  }));
});
def('exceptionAction', 'manager', (rt, p, user) => {
  const action = oneOf(p.action, ['acknowledge', 'assign', 'progress', 'resolve', 'reopen'] as const);
  exceptionAction(rt.db, str(p.id, 64), action, user.upn, { owner: p.owner ? str(p.owner, 120) : undefined, dueDate: p.dueDate ? date(p.dueDate) : undefined, note: p.note ? str(p.note, 2000) : undefined, evidence: p.evidence ? str(p.evidence, 500) : undefined });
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
  const formUrl = rt.app.intake.formUrl || host.demoIntakeUrl() || '';
  return {
    environment: rt.env, dataDir: rt.dir, app: { ...rt.app, sync: { ...rt.app.sync, graph: rt.app.sync.graph ? { ...rt.app.sync.graph, workerCertPrivateKeyPath: rt.app.sync.graph.workerCertPrivateKeyPath ? '(set)' : undefined } : undefined } },
    site: rt.site, rosterCheck: validateContinuity(slotsForServiceRange(rt.site, t, addDays(t, 27))), weekSlots: slotsForServiceRange(rt.site, weekStartFor(t, rt.site.schedule.weekStartsOn), addDays(weekStartFor(t, rt.site.schedule.weekStartsOn), 6)).length,
    ai: await aiHealth(rt.app.ai), aiDiag: await aiDiagnosis(rt), health: health(rt), formUrl, demoIntakeUrl: host.demoIntakeUrl(),
    qr: formUrl ? await QRCode.toDataURL(formUrl, { errorCorrectionLevel: 'M', margin: 2, width: 320 }) : null,
    nextWeeklyRunUtc: scheduledRunUtc(rt.site, weekStartFor(t, rt.site.schedule.weekStartsOn)),
  };
});
def('aiCheck', 'viewer', (rt) => aiDiagnosis(rt));
/** Asks the LOCAL Ollama to download the approved model. Ollama itself does the download; this app never talks to the internet. */
def('aiPull', 'admin', async (rt, _p, user) => {
  assertLocalOnly(rt.app.ai);
  const res = await fetch(`${rt.app.ai.baseUrl}/api/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: rt.app.ai.model, stream: false }), signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok) throw new Error(`Ollama could not download the model (HTTP ${res.status}). Check the internet connection or ask DSV IT to provision the model offline.`);
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'ai_model_pull', 'ai', rt.app.ai.model, '{}');
  return aiDiagnosis(rt);
});
/** Runs one real narration of the current week and reports mode, latency and any fallback reason. Publishes nothing. */
def('aiTest', 'manager', async (rt, _p, user) => {
  const t0 = Date.now();
  const per = periodFor(rt.site, 'weekly', today(rt));
  const r: any = await publishPeriod(rt.db, rt.site, { cadence: 'weekly', periodStart: per.start, environment: rt.env, trigger: 'preview', actor: user.upn, ai: rt.app.ai, leases: rt.leases, holder: `desktop:${process.pid}` });
  return { mode: r.narrative?.mode ?? 'deterministic', fallbackReason: r.narrative?.fallbackReason ?? null, model: r.narrative?.model ?? null, millis: Date.now() - t0 };
});
def('saveSettings', 'admin', (rt, p, user) => {
  const a = structuredClone(rt.app);
  if (p.aiEnabled !== undefined) a.ai.enabled = !!p.aiEnabled;
  if (p.aiModel !== undefined) { const m = str(p.aiModel, 80); if (!a.ai.approvedModels.includes(m)) throw new Error('Model is not on the approved list'); a.ai.model = m; }
  if (p.formUrl !== undefined) { const u = str(p.formUrl, 500); if (u && !/^https:\/\/(forms\.office\.com|forms\.microsoft\.com|[a-z0-9-]+\.sharepoint\.com)\//i.test(u) && rt.env === 'dsv') throw new Error('Production form link must be a Microsoft Forms or DSV SharePoint https link'); a.intake.formUrl = u; }
  if (p.postLabel !== undefined) a.intake.postLabel = str(p.postLabel, 120);
  if (p.demoMode !== undefined) a.notifications.demoMode = oneOf(p.demoMode, ['ok', 'fail', 'timeout'] as const);
  if (p.lanPreview !== undefined) { if (rt.env !== 'demo') throw new Error('LAN preview is a demo-only development option'); a.intake.lanPreview = !!p.lanPreview; }
  if (p.importFolder !== undefined) a.sync.importFolder = str(p.importFolder, 500);
  if (p.syncSource !== undefined) { const s = oneOf(p.syncSource, ['demo-local', 'import-folder', 'graph'] as const); if (rt.env === 'dsv' && s === 'demo-local') throw new Error('Demo source is not allowed in the DSV environment'); a.sync.source = s; }
  rt.saveApp(a, user.upn);
  return { ok: true };
});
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
def('signagePdf', 'admin', async (rt, _p, _u, host) => {
  const url = rt.app.intake.formUrl || host.demoIntakeUrl();
  if (!url) throw new Error('Set the form link first');
  const html = await signageHtml(url, rt.app.intake.postLabel, rt.env === 'demo');
  return { saved: await host.saveFile(`DSV-${rt.site.siteId}-guard-QR-sign.pdf`, await host.pdfFromHtml(html), [{ name: 'PDF', extensions: ['pdf'] }]) };
});
def('importFile', 'manager', async (rt, _p, user, host) => {
  const f = await host.pickFile([{ name: 'Approved export', extensions: ['csv', 'json'] }]);
  if (!f) return { cancelled: true };
  const r = readImportFile(f, rt.env);
  let ingested = 0, duplicates = 0;
  for (const e of r.envelopes) ingest(rt.db, rt.site, e).duplicateDelivery ? duplicates++ : ingested++;
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), user.upn, 'manual_import', 'import', f.split(/[\\/]/).pop()!, JSON.stringify({ sha256: r.sha256, ingested, duplicates, errors: r.errors.length }));
  return { ingested, duplicates, errors: r.errors };
});
def('openSource', 'viewer', async (rt, p, _u, host) => {
  const u = new URL(str(p.url, 1000));
  const base = rt.app.sync.graph?.sharePointWebUrl;
  if (u.protocol !== 'https:' || !base || !u.href.startsWith(base)) throw new Error('Only approved SharePoint source links can be opened');
  await host.openExternal(u.href);
  return { ok: true };
});
def('demoSeed', 'admin', async (rt) => { if (rt.env !== 'demo') throw new Error('Demo only'); const r = seedDemo(rt); const c = await runCycle(rt, { trigger: 'manual' }); return { ...r, publications: c.publications }; });
def('switchEnvironment', 'admin', (_rt, p, _u, host) => { host.relaunch(oneOf(p.env, ['demo', 'dsv'] as const)); return { ok: true }; });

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
.post{font-size:16px;margin-top:8px}.demo{background:#fff3cd;border:3px solid #b58900;font-weight:800;padding:6px;font-size:18px}.f{font-size:12px;color:#444;margin-top:10px}</style></head><body>
${demo ? '<div class="demo">SYNTHETIC DEMO SIGN — not for posting at a DSV site</div>' : ''}
<div class="band">${logoBlock('white', 154)}</div><div class="t">Daily Shift Security Checklist</div><div class="s">Scan at the start of every shift — weekdays and weekends</div>
<img class="qr" alt="QR code for the guard checklist" src="${qr}">
<div class="steps"><ol><li>Open your phone camera and scan the code.</li><li>Sign in with your DSV work account.</li><li>Choose <b>Start-of-shift checklist</b>, or add an update / correction later.</li></ol></div>
<div class="url">${esc(url)}</div>
<div class="post">Post: ${esc(postLabel)}</div>
<div class="f">For an urgent situation, follow the site's existing escalation process immediately. This code contains only the link above.</div>
</body></html>`;
}
