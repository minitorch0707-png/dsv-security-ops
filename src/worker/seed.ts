import { DateTime } from 'luxon';
import { slotsForServiceRange, addDays } from '../core/roster';
import { ingest } from '../store/pipeline';
import { evaluateCoverageExceptions } from '../store/snapshot';
import { startChecklist, syntheticExampleWeek, syntheticPriorWeek, PRIOR_WEEK } from '../../fixtures/synthetic';
import type { Runtime } from './runtime';

/**
 * Seed the DEMO environment with synthetic data: a quiet prior week, the one-page example
 * week, and the current week up to now (so pending/missing/live alerts are visible).
 */
export function seedDemo(rt: Runtime, nowIso = new Date().toISOString()): { ingested: number } {
  if (rt.env !== 'demo') throw new Error('Refusing to seed synthetic data into a non-demo environment.');
  let n = 0;
  for (const e of syntheticPriorWeek(rt.site)) { ingest(rt.db, rt.site, e); n++; }
  for (const e of syntheticExampleWeek(rt.site).envelopes) { ingest(rt.db, rt.site, e); n++; }
  const today = DateTime.fromISO(nowIso).setZone(rt.site.timeZone).toISODate()!;
  const slots = slotsForServiceRange(rt.site, '2026-11-30', addDays(today, 1)).filter((s) => s.startUtc < nowIso && Date.parse(s.startUtc) + 15 * 60000 < Date.parse(nowIso));
  const yesterday = addDays(today, -1);
  slots.forEach((s, i) => {
    if (i === 4) return; // one missing slot in the current week
    const cctv = s.serviceDate === yesterday && s.shiftType.endsWith('afternoon');
    ingest(rt.db, rt.site, startChecklist(s, cctv ? {
      checks: { cctv: 'issue_found' },
      extra: { affected_checks: '["cctv"]', issue_details: 'cctv: Camera C-4 (fictional) shows no picture on the guardhouse monitor.', urgency: 'outage', outage_category: 'cctv_outage', immediate_action: 'Power-cycled monitor; no change. Supervisor called.', action_state: 'open', management_notified: 'yes', notification_ref: 'phone' },
    } : {}));
    n++;
  });
  evaluateCoverageExceptions(rt.db, rt.site, PRIOR_WEEK, today, () => nowIso);
  return { ingested: n };
}
