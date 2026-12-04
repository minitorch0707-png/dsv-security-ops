import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DateTime } from 'luxon';
import { addDays, weekStartFor } from '../core/roster';
import { dispatchOutbox, enqueueAckReminders } from '../adapters/notify/outbox';
import { readImportFile } from '../adapters/import/import';
import { ingest, audit } from '../store/pipeline';
import { evaluateCoverageExceptions, goLiveDate } from '../store/snapshot';
import { latestPublication, publishPeriod, scheduledRunUtc, type PublishResult } from '../store/publish';
import { getHeartbeat, getSync, setHeartbeat, setSync, type Heartbeat } from '../store/state';
import { APP_VERSION, type Runtime } from './runtime';

export type SyncOutcome = { ok: boolean; source: string; ingested: number; duplicates: number; errors: string[] };

/** Pull new intake from the configured source into the local cache (idempotent). */
export async function runSync(rt: Runtime, now = () => new Date().toISOString()): Promise<SyncOutcome> {
  const s = getSync(rt.db, rt.app.sync.source);
  s.source = rt.app.sync.source;
  s.lastAttemptUtc = now();
  const out: SyncOutcome = { ok: true, source: s.source, ingested: 0, duplicates: 0, errors: [] };
  try {
    if (rt.app.sync.source === 'demo-local') {
      // Demo intake writes straight into this database: nothing to pull.
    } else if (rt.app.sync.source === 'import-folder') {
      const dir = rt.app.sync.importFolder;
      if (!dir) throw new Error('Import folder not configured (Setup → Sync).');
      if (!fs.existsSync(dir)) throw new Error(`Import folder not found: ${dir}`);
      const done = path.join(dir, 'imported');
      fs.mkdirSync(done, { recursive: true });
      for (const f of fs.readdirSync(dir).filter((x) => /\.(csv|json)$/i.test(x)).sort()) {
        const full = path.join(dir, f);
        const r = readImportFile(full, rt.env);
        for (const e of r.envelopes) {
          const res = ingest(rt.db, rt.site, e, now);
          res.duplicateDelivery ? out.duplicates++ : out.ingested++;
        }
        out.errors.push(...r.errors.map((x) => `${f} row ${x.row}: ${x.message}`));
        audit(rt.db, now(), 'system:sync', 'import_file', 'import', f, { sha256: r.sha256, rows: r.envelopes.length, errors: r.errors.length });
        fs.renameSync(full, path.join(done, `${Date.now()}-${f}`));
      }
      s.watermark = now();
    } else if (rt.app.sync.source === 'graph') {
      const g = rt.app.sync.graph;
      if (!g) throw new Error('Graph not configured — waiting on tenant setup.');
      const { workerTokenProvider, readIntakeDelta } = await import('../adapters/graph/graph');
      const token = rt.graphToken ?? await workerTokenProvider(g);
      const r = await readIntakeDelta(token, g, s.watermark, 'dsv');
      for (const e of r.envelopes) {
        const res = ingest(rt.db, rt.site, e, now);
        res.duplicateDelivery ? out.duplicates++ : out.ingested++;
      }
      out.errors.push(...r.errors);
      s.watermark = r.deltaLink;
    }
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

export type CycleReport = {
  startedUtc: string; finishedUtc: string; sync: SyncOutcome; coverage: { created: number; resolved: number }; reminders: number;
  dispatch: Awaited<ReturnType<typeof dispatchOutbox>>; publications: { periodStart: string; result: PublishResult['status']; revision?: number }[]; recovery: string;
};

/**
 * One scheduled cycle. Safe to run repeatedly (idempotent) and after downtime (catch-up):
 *  1) sync; 2) coverage exceptions; 3) ack reminders; 4) notification outbox;
 *  5) every weekly period whose scheduled run has passed (bounded look-back) is published or
 *     revised if its input changed; 6) heartbeat.
 */
export async function runCycle(rt: Runtime, opts: { now?: () => string; holder?: string; trigger?: 'scheduled' | 'manual'; role?: 'worker' | 'desktop' } = {}): Promise<CycleReport> {
  const now = opts.now ?? (() => new Date().toISOString());
  const holder = opts.holder ?? `${os.hostname()}:${process.pid}`;
  const role = opts.role ?? 'worker';
  const started = now();
  const prevHb = getHeartbeat(rt.db);
  const recovery = prevHb && Date.parse(started) - Date.parse(prevHb.atUtc) > 2 * rt.app.sync.intervalMinutes * 60_000 ? `Recovered after ${Math.round((Date.parse(started) - Date.parse(prevHb.atUtc)) / 60000)} min without a heartbeat; catching up.` : 'normal';

  const sync = await runSync(rt, now);
  const today = DateTime.fromISO(started).setZone(rt.site.timeZone).toISODate()!;
  const lookbackStart = addDays(weekStartFor(today, rt.site.schedule.weekStartsOn), -7 * rt.site.schedule.catchUpWeeks);
  const coverage = evaluateCoverageExceptions(rt.db, rt.site, lookbackStart, addDays(today, 1), now);
  const reminders = enqueueAckReminders(rt.db, rt.site.alerts.ackReminderMinutes, started);
  const dispatch = await dispatchOutbox(rt.db, rt.sink, now);

  const publications: CycleReport['publications'] = [];
  const toUpload: { fileName: string; html: string }[] = [];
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
    if (r.status === 'published') toUpload.push({ fileName: `${r.summaryId}-rev${r.revision}.html`, html: r.html });
  }
  if (rt.site.schedule.dailyAutoPublish) {
    const y = addDays(today, -1);
    const r = await publishPeriod(rt.db, rt.site, { cadence: 'daily', periodStart: y, environment: rt.env, trigger: 'scheduled', actor: `worker:${holder}`, ai: rt.app.ai, leases: rt.leases, holder, now });
    publications.push({ periodStart: y, result: r.status, revision: 'revision' in r ? r.revision : undefined });
    if (r.status === 'published') toUpload.push({ fileName: `${r.summaryId}-rev${r.revision}.html`, html: r.html });
  }
  // Weekly/daily briefings are also published to the SharePoint library (worker identity only; idempotent by file name).
  if (role === 'worker' && toUpload.length && rt.app.sync.source === 'graph' && rt.app.sync.graph?.briefingsLibraryDriveId) {
    try {
      const { workerTokenProvider, uploadBriefing } = await import('../adapters/graph/graph');
      const tp = rt.graphToken ?? await workerTokenProvider(rt.app.sync.graph);
      for (const u of toUpload) { const url = await uploadBriefing(tp, rt.app.sync.graph, u.fileName, u.html); audit(rt.db, now(), `worker:${holder}`, 'briefing_uploaded', 'briefing', u.fileName, { url }); }
    } catch (e) { audit(rt.db, now(), `worker:${holder}`, 'briefing_upload_failed', 'briefing', toUpload[0].fileName, { error: (e as Error).message }); }
  }

  const finished = now();
  const hb: Heartbeat = {
    host: os.hostname(), environment: rt.env, atUtc: finished, version: APP_VERSION,
    lastRun: { job: opts.trigger === 'manual' ? 'cycle(manual)' : 'cycle', startedUtc: started, finishedUtc: finished, ok: sync.ok, message: sync.ok ? `sync ok; ${publications.filter((x) => x.result === 'published').length} published` : `sync failed: ${sync.errors[0]}` },
    nextScheduledUtc: new Date(Date.parse(finished) + rt.app.sync.intervalMinutes * 60_000).toISOString(),
    recovery,
  };
  setHeartbeat(rt.db, hb);
  if (role === 'worker' && rt.app.sync.source === 'graph' && rt.app.sync.graph?.workerStatusListId) {
    try {
      const { workerTokenProvider, writeHeartbeat } = await import('../adapters/graph/graph');
      await writeHeartbeat(await workerTokenProvider(rt.app.sync.graph), rt.app.sync.graph, '1', { HeartbeatUtc: finished, Host: hb.host, LastRunOk: String(sync.ok), Recovery: recovery });
    } catch (e) { audit(rt.db, finished, 'system:worker', 'heartbeat_publish_failed', 'worker', hb.host, { error: (e as Error).message }); }
  }
  return { startedUtc: started, finishedUtc: finished, sync, coverage, reminders, dispatch, publications, recovery };
}

export type Health = {
  environment: string; sync: ReturnType<typeof getSync>; syncStale: boolean; heartbeat: Heartbeat | null; heartbeatAgeMinutes: number | null; workerState: 'healthy' | 'degraded' | 'silent' | 'never_run';
  outbox: Record<string, number>; openUrgent: number; lastPublication: { summaryId: string; revision: number; generatedAtUtc: string; state: string; mode: string } | null;
};

export function health(rt: Runtime, nowIso = new Date().toISOString()): Health {
  const sync = getSync(rt.db, rt.app.sync.source);
  const hb = getHeartbeat(rt.db);
  const age = hb ? (Date.parse(nowIso) - Date.parse(hb.atUtc)) / 60000 : null;
  const syncStale = rt.env === 'dsv' ? !sync.lastSuccessUtc || (Date.parse(nowIso) - Date.parse(sync.lastSuccessUtc)) / 60000 > rt.site.schedule.staleSyncMinutes : false;
  const workerState = !hb ? 'never_run' : age! > 3 * rt.app.sync.intervalMinutes ? 'silent' : !hb.lastRun?.ok || syncStale ? 'degraded' : 'healthy';
  const outbox: Record<string, number> = {};
  for (const r of rt.db.prepare('SELECT state, COUNT(*) c FROM notification_outbox GROUP BY state').all() as any[]) outbox[r.state] = Number(r.c);
  const openUrgent = Number((rt.db.prepare("SELECT COUNT(*) c FROM exceptions WHERE urgent = 1 AND status != 'resolved'").get() as any).c);
  const lp = rt.db.prepare("SELECT summary_id, revision, generated_at_utc, state, mode FROM publications ORDER BY generated_at_utc DESC LIMIT 1").get() as any;
  return { environment: rt.env, sync, syncStale, heartbeat: hb, heartbeatAgeMinutes: age === null ? null : Math.round(age), workerState, outbox, openUrgent, lastPublication: lp ? { summaryId: lp.summary_id, revision: lp.revision, generatedAtUtc: lp.generated_at_utc, state: lp.state, mode: lp.mode } : null };
}
