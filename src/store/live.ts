/**
 * Live briefings: a daily snapshot and a week-to-date briefing that are regenerated automatically
 * whenever the underlying records change. They are labelled LIVE and are never the final weekly report
 * (that is published at the configured cutoff by publishPeriod).
 */
import { DateTime } from 'luxon';
import type { SiteConfig } from '../core/config';
import { narrate, type AiConfig, type FetchLike } from '../core/ai/ollama';
import { renderBriefingHtml } from '../core/render';
import type { Highlight, ReportFacts } from '../core/report';
import { periodFor } from '../core/roster';
import type { DB } from './db';
import { snapshotAndFacts } from './snapshot';
import { getJson, setJson } from './state';

export type LiveBriefing = {
  kind: 'daily' | 'weekToDate';
  periodStart: string;
  generatedAtUtc: string;
  inputHash: string;
  mode: string;
  modelLabel: string | null;
  fallbackReason: string | null;
  recordCount: number;
  html: string;
  /** The one-minute briefing as shown in the app (same text as the top of the PDF). */
  highlights?: Highlight[];
  facts?: ReportFacts;
  modelOk?: boolean;
  cutoffUtc?: string;
  lastSyncUtc?: string | null;
};

const KEY = (k: LiveBriefing['kind']) => `live:${k}`;
export const getLive = (db: DB, kind: LiveBriefing['kind']) => getJson<LiveBriefing | null>(db, 'worker_state', KEY(kind), null);

/** Regenerates both live briefings when their input changed (or never existed). Returns which were rebuilt. */
export async function refreshLive(db: DB, cfg: SiteConfig, o: { environment: 'demo' | 'dsv'; ai: AiConfig; fetchFn?: FetchLike; now?: () => string }): Promise<{ rebuilt: LiveBriefing['kind'][]; skipped: string | null }> {
  const now = o.now ?? (() => new Date().toISOString());
  if (!db.prepare('SELECT 1 FROM intake_records LIMIT 1').get()) return { rebuilt: [], skipped: 'no records yet' };
  const t = now();
  const today = DateTime.fromISO(t).setZone(cfg.timeZone).toISODate()!;
  const jobs: { kind: LiveBriefing['kind']; cadence: 'daily' | 'weekly'; start: string }[] = [
    { kind: 'daily', cadence: 'daily', start: today },
    { kind: 'weekToDate', cadence: 'weekly', start: periodFor(cfg, 'weekly', today).start },
  ];
  const rebuilt: LiveBriefing['kind'][] = [];
  for (const j of jobs) {
    const { snapshot, facts, hash } = snapshotAndFacts(db, cfg, j.cadence, j.start, t, o.environment);
    const prev = getLive(db, j.kind);
    if (prev && prev.inputHash === hash && prev.periodStart === j.start && prev.facts?.brief) continue;
    const narrative = await narrate(facts, snapshot, o.ai, o.fetchFn, now);
    const html = renderBriefingHtml(snapshot, facts, narrative.highlights, { revision: 0, generatedAtUtc: t, state: 'live', mode: narrative.mode, modelLabel: narrative.model?.name, fallbackReason: narrative.fallbackReason }, undefined);
    const rec = db.prepare('SELECT COUNT(*) c FROM shift_reports').get() as { c: number };
    setJson(db, 'worker_state', KEY(j.kind), { kind: j.kind, periodStart: j.start, generatedAtUtc: t, inputHash: hash, mode: narrative.mode, modelLabel: narrative.model?.name ?? null, fallbackReason: narrative.fallbackReason ?? null, recordCount: Number(rec.c), html, highlights: narrative.highlights, facts, cutoffUtc: t, lastSyncUtc: snapshot.sync.lastSuccessUtc } satisfies LiveBriefing);
    rebuilt.push(j.kind);
  }
  return { rebuilt, skipped: null };
}
