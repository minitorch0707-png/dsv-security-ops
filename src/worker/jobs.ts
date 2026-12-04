import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { DateTime } from 'luxon';
import { addDays, weekStartFor } from '../core/roster';
import { dispatchOutbox, enqueueAckReminders } from '../adapters/notify/outbox';
import { ingest, audit } from '../store/pipeline';
import { pullFeed, FeedError } from '../adapters/relay/feed';
import { refreshLive } from '../store/live';
import { evaluateCoverageExceptions, goLiveDate } from '../store/snapshot';
import { latestPublication, publishPeriod, scheduledRunUtc, type PublishResult } from '../store/publish';
import { getHeartbeat, getSync, setHeartbeat, setSync, type Heartbeat } from '../store/state';
import { APP_VERSION, type Runtime } from './runtime';
import { saveFormFiles, type FormFilesResult } from './formFiles';
import { queueBriefingEmails, sendQueuedEmails } from './email';
import { writeFollowupLog } from './followupLog';
import { syncActions, type ActionSyncResult } from './sharedActions';
import { maybeBuildHandover } from '../store/handover';

export type SyncOutcome = { ok: boolean; source: string; ingested: number; duplicates: number; errors: string[] };

/** Pull new intake from the configured source into the local cache (idempotent). */
export async function runSync(rt: Runtime, now = () => new Date().toISOString()): Promise<SyncOutcome> {
  const s = getSync(rt.db, rt.app.sync.source);
  s.source = rt.app.sync.source;
  s.lastAttemptUtc = now();
  const out: SyncOutcome = { ok: true, source: s.source, ingested: 0, duplicates: 0, errors: [] };
  try {
    if (rt.app.sync.source === 'relay') {
      // Hosted form relay: pull everything after the saved cursor (pages of 200) through the authenticated feed.
      let after = Number(s.watermark ?? 0) || 0;
      for (let page = 0; page < 50; page++) {
        const r = await pullFeed({ baseUrl: rt.app.relay.baseUrl, token: rt.relayToken(), after, formLabel: rt.app.forms.formLabel, receivedAtUtc: now() });
        for (const e of r.envelopes) { const res = ingest(rt.db, rt.site, e, now); res.duplicateDelivery ? out.duplicates++ : out.ingested++; }
        out.errors.push(...r.skipped);
        after = r.nextAfter; s.watermark = String(after);
        if (!r.more) break;
      }
    }
    // (demo-local intake writes straight into the demo database; manual-import happens through the Import button.)
    s.lastSuccessUtc = now();
    s.lastError = out.errors.length ? out.errors.slice(0, 5).join(' | ') : null;
    s.consecutiveFailures = 0;
  } catch (e) {
    out.ok = false;
    out.errors.push((e as Error).message);
    s.lastError = (e as Error).message;
    s.consecutiveFailures += 1;
  }
  setSync(rt.db, s);
  return out;
}

/** Saves a final weekly briefing as HTML (always) and PDF (when a renderer is available) in <data>/briefings. */
/** Morning handovers are also kept as files next to the weekly briefings (<output>/Morning handovers). */
export async function saveHandoverFiles(rt: Runtime, date: string, html: string): Promise<string | null> {
  const base = rt.app.output?.folder || rt.defaultOutputDir;
  if (!base) return null;
  const dir = path.join(base, 'Morning handovers');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${date} Morning handover`);
  fs.writeFileSync(f + '.html', html);
  if (rt.pdf) { try { fs.writeFileSync(f + '.pdf', await rt.pdf(html)); return f + '.pdf'; } catch { /* html kept */ } }
  return f + '.html';
}

export async function saveFinalFiles(rt: Runtime, summaryId: string, revision: number, html: string): Promise<{ html: string; pdf: string | null; pdfError: string | null }> {
  const dir = path.join(rt.dir, 'briefings'); fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${summaryId}-r${revision}`);
  fs.writeFileSync(base + '.html', html);
  let pdf: string | null = null, pdfError: string | null = null;
  if (rt.pdf) { try { fs.writeFileSync(base + '.pdf', await rt.pdf(html)); pdf = base + '.pdf'; } catch (e) { pdfError = (e as Error).message; } }
  else pdfError = 'No PDF renderer available in this process.';
  // Copy to the manager-visible folder (no app account needed to open these files).
  const outDir = rt.app.output?.folder || rt.defaultOutputDir || null;
  let shared: string | null = null, sharedError: string | null = null;
  if (outDir) {
    try {
      fs.mkdirSync(outDir, { recursive: true });
      const name = path.basename(base);
      fs.copyFileSync(base + '.html', path.join(outDir, name + '.html'));
      if (pdf) fs.copyFileSync(pdf, path.join(outDir, name + '.pdf'));
      shared = path.join(outDir, name + (pdf ? '.pdf' : '.html'));
    } catch (e) { sharedError = (e as Error).message; }
  }
  audit(rt.db, new Date().toISOString(), 'worker', 'briefing_files_saved', 'briefing', summaryId, { revision, html: base + '.html', pdf, pdfError, shared, sharedError });
  return { html: base + '.html', pdf, pdfError };
}

export type CycleReport = {
  startedUtc: string; finishedUtc: string; sync: SyncOutcome; coverage: { created: number; resolved: number }; reminders: number;
  dispatch: Awaited<ReturnType<typeof dispatchOutbox>>; publications: { periodStart: string; result: PublishResult['status']; revision?: number }[]; recovery: string; liveRebuilt?: string[]; formFiles?: FormFilesResult; handover?: string | null; actions?: ActionSyncResult; email?: { queued: number; sent: number; failed: number; skipped: string | null };
};

/**
 * One scheduled cycle. Safe to run repeatedly (idempotent) and after downtime (catch-up):
 *  1) sync; 2) coverage exceptions; 3) ack reminders; 4) notification outbox;
 *  5) every weekly period whose scheduled run has passed (bounded look-back) is published or
 *     revised if its input changed; 6) heartbeat.
 */
/** One cycle at a time per runtime: a manual "Check now" while the scheduled cycle is running joins it
 *  (with a slow local model the cycles would otherwise overlap and race to publish the same revision). */
const inFlight = new WeakMap<Runtime, Promise<CycleReport>>();
export function runCycle(rt: Runtime, opts: { now?: () => string; holder?: string; trigger?: 'scheduled' | 'manual'; everyMinutes?: number } = {}): Promise<CycleReport> {
  const running = inFlight.get(rt);
  if (running) return running;
  const p = runCycleOnce(rt, opts).finally(() => { if (inFlight.get(rt) === p) inFlight.delete(rt); });
  inFlight.set(rt, p);
  return p;
}

let cycleSeq = 0;
async function runCycleOnce(rt: Runtime, opts: { now?: () => string; holder?: string; trigger?: 'scheduled' | 'manual'; everyMinutes?: number }): Promise<CycleReport> {
  const now = opts.now ?? (() => new Date().toISOString());
  // Unique per cycle, so the publish lease also separates two cycles of the same process.
  const holder = `${opts.holder ?? `${os.hostname()}:${process.pid}`}#${++cycleSeq}`;
  const started = now();
  const prevHb = getHeartbeat(rt.db);
  const recovery = prevHb && Date.parse(started) - Date.parse(prevHb.atUtc) > 2 * rt.app.sync.intervalMinutes * 60_000 ? `Recovered after ${Math.round((Date.parse(started) - Date.parse(prevHb.atUtc)) / 60000)} min without a heartbeat; catching up.` : 'normal';

  const sync = await runSync(rt, now);
  // Follow-up actions done on the other paired computers (and this one's, sent to them).
  let actions: ActionSyncResult | undefined;
  try { actions = await syncActions(rt, { now }); } catch (e) { audit(rt.db, now(), 'worker', 'actions_sync_failed', 'actions', 'shared', { error: (e as Error).message }); }
  const today = DateTime.fromISO(started).setZone(rt.site.timeZone).toISODate()!;
  const lookbackStart = addDays(weekStartFor(today, rt.site.schedule.weekStartsOn), -7 * rt.site.schedule.catchUpWeeks);
  const coverage = evaluateCoverageExceptions(rt.db, rt.site, lookbackStart, addDays(today, 1), now);
  const reminders = enqueueAckReminders(rt.db, rt.site.alerts.ackReminderMinutes, started);
  const dispatch = await dispatchOutbox(rt.db, rt.sink, now);

  // Today / Week to date are rebuilt first, as soon as new forms are in, with the instant template wording
  // (never waiting on a local model), so the briefing is current within a minute of a submission.
  let liveRebuilt: string[] = [];
  try { liveRebuilt = (await refreshLive(rt.db, rt.site, { environment: rt.env, ai: { ...rt.app.ai, enabled: false }, now })).rebuilt; } catch (e) { audit(rt.db, now(), 'worker', 'live_refresh_failed', 'briefing', 'live', { error: (e as Error).message }); }

  // Audit folder: every form as a dated PDF + JSON on this computer (bounded per cycle).
  let formFiles: FormFilesResult | undefined;
  try { formFiles = await saveFormFiles(rt, { limit: 50 }); } catch (e) { audit(rt.db, now(), 'worker', 'form_files_failed', 'folder', 'forms', { error: (e as Error).message }); }

  const publications: CycleReport['publications'] = [];
  const publishedForEmail: { cadence: 'weekly' | 'daily'; summaryId: string; html: string }[] = [];
  // Go-live: never publish periods before the first week that has any intake (no back-filled empty weeks).
  const live = goLiveDate(rt.db, rt.site);
  const first = live ? weekStartFor(live, rt.site.schedule.weekStartsOn) : null;
  for (let p = lookbackStart; p <= today; p = addDays(p, 7)) {
    if (!first || p < first) continue;
    if (now() < scheduledRunUtc(rt.site, p)) continue;
    const latest = latestPublication(rt.db, rt.site.siteId, 'weekly', p);
    const r = await publishPeriod(rt.db, rt.site, {
      cadence: 'weekly', periodStart: p, environment: rt.env, trigger: latest ? 'scheduled' : recovery === 'normal' ? 'scheduled' : 'catch_up',
      actor: `worker:${holder}`, ai: rt.app.ai, leases: rt.leases, holder, now,
    });
    publications.push({ periodStart: p, result: r.status, revision: 'revision' in r ? r.revision : undefined });
    if (r.status === 'published') { await saveFinalFiles(rt, r.summaryId, r.revision, r.html); publishedForEmail.push({ cadence: 'weekly', summaryId: r.summaryId, html: r.html }); }
  }
  if (rt.site.schedule.dailyAutoPublish) {
    const y = addDays(today, -1);
    const r = await publishPeriod(rt.db, rt.site, { cadence: 'daily', periodStart: y, environment: rt.env, trigger: 'scheduled', actor: `worker:${holder}`, ai: rt.app.ai, leases: rt.leases, holder, now });
    publications.push({ periodStart: y, result: r.status, revision: 'revision' in r ? r.revision : undefined });
    if (r.status === 'published') publishedForEmail.push({ cadence: 'daily', summaryId: r.summaryId, html: r.html });
  }
  // Morning handover for the day supervisor (once a day at the handover time; caught up if the computer was off).
  let handover: ReturnType<typeof maybeBuildHandover> = null;
  try {
    handover = maybeBuildHandover(rt.db, rt.site, { nowUtc: now(), time: rt.app.handover?.time ?? '06:00', env: rt.env });
    if (handover) await saveHandoverFiles(rt, handover.date, handover.html);
  } catch (e) { audit(rt.db, now(), 'worker', 'handover_failed', 'handover', 'today', { error: (e as Error).message }); }
  // Audit folder: the follow-up log (every problem from report to close).
  try { await writeFollowupLog(rt, now()); } catch (e) { audit(rt.db, now(), 'worker', 'followup_log_failed', 'folder', 'forms', { error: (e as Error).message }); }

  // Emails (off by default: nothing is queued or sent until turned on in Setup).
  let email: CycleReport['email'];
  try {
    const queued = queueBriefingEmails(rt, { now: now(), newForms: sync.ingested, liveRebuilt, published: publishedForEmail, handover });
    email = { queued, ...(await sendQueuedEmails(rt, { now })) };
  } catch (e) { audit(rt.db, now(), 'worker', 'email_failed', 'email', 'briefing', { error: (e as Error).message }); }
  const finished = now();
  const hb: Heartbeat = {
    host: os.hostname(), environment: rt.env, atUtc: finished, version: APP_VERSION,
    lastRun: { job: opts.trigger === 'manual' ? 'cycle(manual)' : 'cycle', startedUtc: started, finishedUtc: finished, ok: sync.ok, message: sync.ok ? `sync ok; ${publications.filter((x) => x.result === 'published').length} published` : `sync failed: ${sync.errors[0]}` },
    nextScheduledUtc: new Date(Date.parse(finished) + (opts.everyMinutes ?? rt.app.sync.intervalMinutes) * 60_000).toISOString(),
    recovery,
  };
  setHeartbeat(rt.db, hb);
  return { startedUtc: started, finishedUtc: finished, sync, coverage, reminders, dispatch, publications, recovery, liveRebuilt, formFiles, email, handover: handover?.date ?? null, actions };
}

export type Health = {
  environment: string; sync: ReturnType<typeof getSync>; syncStale: boolean; heartbeat: Heartbeat | null; heartbeatAgeMinutes: number | null; workerState: 'healthy' | 'degraded' | 'silent' | 'never_run';
  outbox: Record<string, number>; openUrgent: number; lastPublication: { summaryId: string; revision: number; generatedAtUtc: string; state: string; mode: string } | null;
};

export function health(rt: Runtime, nowIso = new Date().toISOString()): Health {
  const sync = getSync(rt.db, rt.app.sync.source);
  const hb = getHeartbeat(rt.db);
  const age = hb ? (Date.parse(nowIso) - Date.parse(hb.atUtc)) / 60000 : null;
  const syncStale = rt.env === 'dsv' && rt.app.sync.source !== 'manual-import' ? !sync.lastSuccessUtc || (Date.parse(nowIso) - Date.parse(sync.lastSuccessUtc)) / 60000 > rt.site.schedule.staleSyncMinutes : false;
  const workerState = !hb ? 'never_run' : age! > 3 * rt.app.sync.intervalMinutes ? 'silent' : !hb.lastRun?.ok || syncStale ? 'degraded' : 'healthy';
  const outbox: Record<string, number> = {};
  for (const r of rt.db.prepare('SELECT state, COUNT(*) c FROM notification_outbox GROUP BY state').all() as any[]) outbox[r.state] = Number(r.c);
  const openUrgent = Number((rt.db.prepare("SELECT COUNT(*) c FROM exceptions WHERE urgent = 1 AND status != 'resolved'").get() as any).c);
  const lp = rt.db.prepare("SELECT summary_id, revision, generated_at_utc, state, mode FROM publications ORDER BY generated_at_utc DESC LIMIT 1").get() as any;
  return { environment: rt.env, sync, syncStale, heartbeat: hb, heartbeatAgeMinutes: age === null ? null : Math.round(age), workerState, outbox, openUrgent, lastPublication: lp ? { summaryId: lp.summary_id, revision: lp.revision, generatedAtUtc: lp.generated_at_utc, state: lp.state, mode: lp.mode } : null };
}
