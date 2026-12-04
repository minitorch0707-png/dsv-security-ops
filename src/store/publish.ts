import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import type { SiteConfig } from '../core/config';
import { narrate, type AiConfig, type FetchLike, type Narrative } from '../core/ai/ollama';
import { renderBriefingHtml, type LinkFn, inAppLinks } from '../core/render';
import { addDays, periodFor, slotsForServiceRange } from '../core/roster';
import type { DB } from './db';
import { audit, systemClock, type Clock } from './pipeline';
import { snapshotAndFacts, summaryIdFor } from './snapshot';
import { setJson, type LeaseStore } from './state';

type Row = Record<string, any>;

export type PublishOptions = {
  cadence: 'weekly' | 'daily';
  periodStart: string;
  environment: 'demo' | 'dsv';
  trigger: 'scheduled' | 'manual' | 'catch_up' | 'revision' | 'preview';
  actor: string;
  ai: AiConfig;
  fetchFn?: FetchLike;
  leases: LeaseStore;
  holder: string;
  /** Manager-approved exception: publish despite stale sync (labelled + audited). */
  allowStale?: { approvedBy: string; reason: string };
  link?: LinkFn;
  now?: Clock;
};

export type PublishResult =
  | { status: 'published'; summaryId: string; revision: number; publicationId: string; mode: string; state: string; html: string }
  | { status: 'unchanged'; summaryId: string; revision: number }
  | { status: 'held_stale'; summaryId: string; html: string; reason: string }
  | { status: 'not_due'; summaryId: string; dueUtc: string }
  | { status: 'busy'; summaryId: string; holder?: string }
  | { status: 'preview'; summaryId: string; html: string; narrative: Narrative }
  | { status: 'refused'; summaryId: string; reason: string };

/** The instant after which a period may be generated: latest due cutoff of any in-period slot. */
export function periodCutoffUtc(cfg: SiteConfig, cadence: 'weekly' | 'daily', periodStart: string): string {
  const end = cadence === 'weekly' ? addDays(periodStart, 6) : periodStart;
  const slots = slotsForServiceRange(cfg, periodStart, end).filter((s) => !s.cancelled);
  return slots.reduce((m, s) => (s.dueUtc > m ? s.dueUtc : m), `${periodStart}T00:00:00.000Z`);
}

/** The scheduled weekly run instant for a period (e.g. the following Monday 13:00 site-local). */
export function scheduledRunUtc(cfg: SiteConfig, periodStart: string): string {
  const nextWeekStart = addDays(periodStart, 7);
  const back = (DateTime.fromISO(nextWeekStart).weekday - cfg.schedule.weeklyRunWeekday + 7) % 7;
  const runDate = addDays(nextWeekStart, (7 - back) % 7);
  const [h, m] = cfg.schedule.weeklyRunTime.split(':').map(Number);
  const local = DateTime.fromObject({ year: +runDate.slice(0, 4), month: +runDate.slice(5, 7), day: +runDate.slice(8, 10), hour: h, minute: m }, { zone: cfg.timeZone });
  const cutoff = periodCutoffUtc(cfg, 'weekly', periodStart);
  const iso = local.toUTC().toISO()!;
  return iso > cutoff ? iso : cutoff;
}

export function latestPublication(db: DB, siteId: string, cadence: string, periodStart: string): Row | undefined {
  return db.prepare("SELECT * FROM publications WHERE site_id = ? AND cadence = ? AND period_start = ? ORDER BY revision DESC LIMIT 1").get(siteId, cadence, periodStart) as Row | undefined;
}

/**
 * Generate and (if the input changed) publish a new revision. Idempotent: repeating with the
 * same input returns `unchanged`. Guarded by a lease so a manual "Run now" cannot race the
 * scheduled run, even across hosts when the lease store is shared.
 */
export async function publishPeriod(db: DB, cfg: SiteConfig, o: PublishOptions): Promise<PublishResult> {
  const now = o.now ?? systemClock;
  const summaryId = summaryIdFor(cfg, o.cadence, o.periodStart);
  const t = now();
  const cutoff = periodCutoffUtc(cfg, o.cadence, o.periodStart);
  const dataCutoff = t;

  if (o.trigger === 'preview') {
    const { snapshot, facts } = snapshotAndFacts(db, cfg, o.cadence, o.periodStart, dataCutoff, o.environment);
    const narrative = await narrate(facts, snapshot, o.ai, o.fetchFn, now);
    const html = renderBriefingHtml(snapshot, facts, narrative.highlights, { revision: 0, generatedAtUtc: t, state: 'preview', mode: narrative.mode, modelLabel: narrative.model?.name, fallbackReason: narrative.fallbackReason }, o.link ?? inAppLinks);
    return { status: 'preview', summaryId, html, narrative };
  }
  if (t < cutoff) return { status: 'not_due', summaryId, dueUtc: cutoff };
  if (o.environment === 'dsv' && cfg.roster.some((r) => r.exampleTimes)) {
    return { status: 'refused', summaryId, reason: 'The roster still uses example clock times. Confirm the shift times (Setup → Shift times) before publishing.' };
  }

  if (!(db.prepare('SELECT 1 FROM intake_records LIMIT 1').get())) {
    return { status: 'refused', summaryId, reason: 'No intake data in this environment yet (unseeded); nothing is published.' };
  }
  const leaseName = `publish:${cfg.siteId}:${o.cadence}:${o.periodStart}`;
  if (!o.leases.acquire(leaseName, o.holder, 600, t)) return { status: 'busy', summaryId };
  try {
    const { snapshot, facts, hash } = snapshotAndFacts(db, cfg, o.cadence, o.periodStart, dataCutoff, o.environment);
    if (snapshot.sync.stale && !o.allowStale) {
      const narrative = await narrate(facts, snapshot, { ...o.ai, enabled: false }, o.fetchFn, now);
      const html = renderBriefingHtml(snapshot, facts, narrative.highlights, { revision: 0, generatedAtUtc: t, state: 'degraded_draft', mode: 'deterministic' }, o.link ?? inAppLinks);
      setJson(db, 'worker_state', `draft:${summaryId}`, { atUtc: t, hash, lastSync: snapshot.sync.lastSuccessUtc });
      audit(db, t, o.actor, 'publication_held_stale', 'briefing', summaryId, { lastSync: snapshot.sync.lastSuccessUtc });
      return { status: 'held_stale', summaryId, html, reason: `Sync stale (last success ${snapshot.sync.lastSuccessUtc ?? 'never'})` };
    }
    const latest = latestPublication(db, cfg.siteId, o.cadence, o.periodStart);
    if (latest && latest.input_hash === hash) return { status: 'unchanged', summaryId, revision: latest.revision };

    const narrative = await narrate(facts, snapshot, o.ai, o.fetchFn, now);
    // The local model can take a while; if another writer published meanwhile, keep theirs.
    const after = latestPublication(db, cfg.siteId, o.cadence, o.periodStart);
    if ((after?.revision ?? 0) !== (latest?.revision ?? 0)) return after!.input_hash === hash ? { status: 'unchanged', summaryId, revision: after!.revision } : { status: 'busy', summaryId };
    const revision = (latest?.revision ?? 0) + 1;
    const state = snapshot.sync.stale ? 'published_stale' : 'published';
    const html = renderBriefingHtml(snapshot, facts, narrative.highlights, { revision, generatedAtUtc: t, state, mode: narrative.mode, modelLabel: narrative.model ? `${narrative.model.name}@${(narrative.model.digest ?? '').slice(0, 12)}` : undefined, fallbackReason: narrative.fallbackReason }, o.link ?? inAppLinks);
    const id = randomUUID();
    db.prepare(`INSERT INTO publications (id, summary_id, site_id, cadence, period_start, period_end, revision, input_hash, generated_at_utc, data_cutoff_utc, state, trigger, mode, model_json, snapshot_json, facts_json, narrative_json, html, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, summaryId, cfg.siteId, o.cadence, o.periodStart, snapshot.periodEnd, revision, hash, t, dataCutoff, state, latest ? (o.trigger === 'scheduled' ? 'revision' : o.trigger) : o.trigger,
      narrative.mode, narrative.model ? JSON.stringify(narrative.model) : null, JSON.stringify(snapshot), JSON.stringify(facts), JSON.stringify(narrative), html, o.actor,
    );
    audit(db, t, o.actor, 'briefing_published', 'briefing', summaryId, { revision, hash, state, mode: narrative.mode, fallbackReason: narrative.fallbackReason, allowStale: o.allowStale ?? null });
    return { status: 'published', summaryId, revision, publicationId: id, mode: narrative.mode, state, html };
  } finally {
    o.leases.release(leaseName, o.holder);
  }
}

export { periodFor };
