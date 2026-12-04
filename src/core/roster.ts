import { DateTime } from 'luxon';
import type { RosterOverride, RosterVersion, ShiftDef, SiteConfig } from './config';
import type { ShiftType } from './form-schema';

/**
 * Schedule instances ("slots"). Instants are UTC ISO strings; site-local dates are plain
 * YYYY-MM-DD strings, never ambiguous formats.
 */
export type Slot = {
  slotKey: string; // BRA|2026-12-03|weekday_morning|main
  siteId: string;
  serviceDate: string; // reporting date (attribution rule applied)
  startLocalDate: string; // the date the shift actually starts (what the guard answers)
  shiftType: ShiftType;
  shiftCode: string;
  instance: string; // 'main' or override instance id
  displayId: string; // DSV-BRA-20261203-01
  startUtc: string;
  endUtc: string;
  startLocal: string; // 2026-12-03T07:00 (wall clock, for display)
  endLocal: string;
  realDurationMinutes: number;
  dueUtc: string; // shift end + grace (late after this; Missing flagged after this)
  earliestOnTimeUtc: string;
  weekStart: string; // service-week start date
  rosterVersion: string;
  overrideId?: string;
  overrideReason?: string;
  cancelled?: boolean;
  dstNote?: 'start_in_skipped_hour' | 'start_in_repeated_hour' | 'spans_dst_change';
};

export const isoDate = (d: DateTime) => d.toISODate()!;

export function parseLocalDate(s: string, zone: string): DateTime {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Invalid local date "${s}" (expected YYYY-MM-DD)`);
  const d = DateTime.fromISO(s, { zone });
  if (!d.isValid || d.toISODate() !== s) throw new Error(`Invalid local date "${s}"`);
  return d.startOf('day');
}

export function addDays(date: string, n: number): string {
  return DateTime.fromISO(date, { zone: 'UTC' }).plus({ days: n }).toISODate()!;
}

export function isoWeekday(date: string): number {
  return DateTime.fromISO(date, { zone: 'UTC' }).weekday;
}

export function weekStartFor(date: string, weekStartsOn: number): string {
  const wd = isoWeekday(date);
  const back = (wd - weekStartsOn + 7) % 7;
  return addDays(date, -back);
}

/**
 * Resolve a site-local wall-clock time to an instant, with explicit DST handling:
 *  - skipped hour (spring forward): the time does not exist; we move forward to the first
 *    valid instant after the gap and flag it;
 *  - repeated hour (fall back): the time occurs twice; we take the FIRST occurrence (the
 *    earlier, daylight-time offset) and flag it.
 */
export function resolveLocal(date: string, time: string, zone: string): { dt: DateTime; note?: 'skipped' | 'repeated' } {
  const [h, m] = time.split(':').map(Number);
  const [Y, M, D] = date.split('-').map(Number);
  const naive = { year: Y, month: M, day: D, hour: h, minute: m };
  const dt = DateTime.fromObject(naive, { zone });
  if (!dt.isValid) throw new Error(`Cannot resolve ${date} ${time} in ${zone}`);
  if (dt.hour !== h || dt.minute !== m || dt.day !== D) {
    // Luxon shifted the wall time forward → it was in the gap.
    return { dt, note: 'skipped' };
  }
  // Repeated-hour detection: same wall time one hour later in real time is also this wall time
  const earlier = dt.minus({ hours: 1 });
  const later = dt.plus({ hours: 1 });
  const sameWall = (x: DateTime) => x.hour === h && x.minute === m && x.day === D;
  if (sameWall(later)) return { dt, note: 'repeated' }; // dt is already first occurrence
  if (sameWall(earlier)) return { dt: earlier, note: 'repeated' };
  return { dt };
}

function addWallClock(date: string, time: string, minutes: number): { date: string; time: string } {
  const n = DateTime.fromISO(`${date}T${time}`, { zone: 'UTC' }).plus({ minutes });
  return { date: n.toISODate()!, time: n.toFormat('HH:mm') };
}

export function rosterFor(cfg: SiteConfig, serviceDate: string): RosterVersion {
  const r = cfg.roster.find((v) => v.effectiveFrom <= serviceDate && (v.effectiveTo === null || serviceDate < v.effectiveTo));
  if (!r) throw new Error(`No roster version effective on ${serviceDate}`);
  return r;
}

export function displayIdFor(cfg: SiteConfig, serviceDate: string, code: string, instance = 'main'): string {
  const base = `${cfg.orgPrefix}-${cfg.siteId}-${serviceDate.replaceAll('-', '')}-${code}`;
  return instance === 'main' ? base : `${base}-${instance.toUpperCase()}`;
}

export const slotKeyFor = (siteId: string, serviceDate: string, type: string, instance = 'main') => `${siteId}|${serviceDate}|${type}|${instance}`;

function buildSlot(cfg: SiteConfig, r: RosterVersion, def: ShiftDef, serviceDate: string, startDate: string, start: string, duration: number, instance: string, ov?: RosterOverride): Slot {
  const zone = cfg.timeZone;
  const s = resolveLocal(startDate, start, zone);
  const endWall = addWallClock(startDate, start, duration);
  const e = resolveLocal(endWall.date, endWall.time, zone);
  const startUtc = s.dt.toUTC();
  const endUtc = e.dt.toUTC();
  const real = Math.round(endUtc.diff(startUtc, 'minutes').minutes);
  let dstNote: Slot['dstNote'];
  if (s.note === 'skipped') dstNote = 'start_in_skipped_hour';
  else if (s.note === 'repeated') dstNote = 'start_in_repeated_hour';
  else if (real !== duration) dstNote = 'spans_dst_change';
  return {
    slotKey: slotKeyFor(cfg.siteId, serviceDate, def.type, instance),
    siteId: cfg.siteId,
    serviceDate,
    startLocalDate: startDate,
    shiftType: def.type,
    shiftCode: def.code,
    instance,
    displayId: displayIdFor(cfg, serviceDate, def.code, instance),
    startUtc: startUtc.toISO()!,
    endUtc: endUtc.toISO()!,
    startLocal: `${startDate}T${s.dt.toFormat('HH:mm')}`,
    endLocal: `${e.dt.toISODate()}T${e.dt.toFormat('HH:mm')}`,
    realDurationMinutes: real,
    // End-of-shift checklist: due when the shift ends, plus a short grace period.
    dueUtc: endUtc.plus({ minutes: cfg.grace.dueAfterEndMinutes ?? 60 }).toISO()!,
    earliestOnTimeUtc: startUtc.minus({ minutes: cfg.grace.earlyAllowanceMinutes }).toISO()!,
    weekStart: weekStartFor(serviceDate, cfg.schedule.weekStartsOn),
    rosterVersion: r.version,
    overrideId: ov?.id,
    overrideReason: ov?.reason,
    dstNote,
  };
}

/** All slots whose SERVICE date falls in [fromDate, toDate] inclusive, including cancelled ones (flagged). */
export function slotsForServiceRange(cfg: SiteConfig, fromDate: string, toDate: string): Slot[] {
  const out: Slot[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) {
    const r = rosterFor(cfg, d);
    for (const def of r.shifts) {
      const startDate = addDays(d, -def.serviceDateOffsetDays);
      const ovs = r.overrides.filter((o) => o.serviceDate === d && o.shiftType === def.type);
      const cancel = ovs.find((o) => o.action === 'cancel');
      const modify = ovs.find((o) => o.action === 'modify');
      if (def.startWeekdays.includes(isoWeekday(startDate))) {
        const slot = buildSlot(cfg, r, def, d, modify?.startDate ?? startDate, modify?.start ?? def.start, modify?.durationMinutes ?? def.durationMinutes, 'main', modify ?? cancel);
        if (cancel) slot.cancelled = true;
        out.push(slot);
      }
      for (const add of ovs.filter((o) => o.action === 'add')) {
        out.push(buildSlot(cfg, r, def, d, add.startDate ?? startDate, add.start ?? def.start, add.durationMinutes ?? def.durationMinutes, add.instance ?? add.id, add));
      }
    }
  }
  return out.sort((a, b) => a.startUtc.localeCompare(b.startUtc) || a.slotKey.localeCompare(b.slotKey));
}

export const activeSlots = (slots: Slot[]) => slots.filter((s) => !s.cancelled);

/** Find the slot a guard means by (shift start date, shift type). Returns all candidates (0, 1, or several). */
export function findSlotsByStart(cfg: SiteConfig, startLocalDate: string, shiftType: string): Slot[] {
  // A shift's service date is within ±2 days of its start date for any sane offset.
  const slots = slotsForServiceRange(cfg, addDays(startLocalDate, -2), addDays(startLocalDate, 2));
  return slots.filter((s) => s.startLocalDate === startLocalDate && s.shiftType === shiftType && !s.cancelled);
}

export type CoverageGap = { kind: 'gap' | 'overlap'; fromUtc: string; toUtc: string; minutes: number; between: [string, string] };

/** Validate that consecutive active shifts tile the timeline (for roster editing and tests). */
export function validateContinuity(slots: Slot[]): CoverageGap[] {
  const s = activeSlots(slots).slice().sort((a, b) => a.startUtc.localeCompare(b.startUtc));
  const issues: CoverageGap[] = [];
  for (let i = 1; i < s.length; i++) {
    const prevEnd = DateTime.fromISO(s[i - 1].endUtc);
    const curStart = DateTime.fromISO(s[i].startUtc);
    const diff = Math.round(curStart.diff(prevEnd, 'minutes').minutes);
    if (diff > 0) issues.push({ kind: 'gap', fromUtc: s[i - 1].endUtc, toUtc: s[i].startUtc, minutes: diff, between: [s[i - 1].slotKey, s[i].slotKey] });
    if (diff < 0) issues.push({ kind: 'overlap', fromUtc: s[i].startUtc, toUtc: s[i - 1].endUtc, minutes: -diff, between: [s[i - 1].slotKey, s[i].slotKey] });
  }
  return issues;
}

export function periodFor(cfg: SiteConfig, cadence: 'weekly' | 'daily', anchorDate: string): { start: string; end: string; label: string } {
  if (cadence === 'daily') return { start: anchorDate, end: anchorDate, label: anchorDate };
  const start = weekStartFor(anchorDate, cfg.schedule.weekStartsOn);
  return { start, end: addDays(start, 6), label: start };
}

export function localNow(cfg: SiteConfig, nowUtc: string): DateTime {
  return DateTime.fromISO(nowUtc, { zone: 'utc' }).setZone(cfg.timeZone);
}

export function formatLocal(cfg: SiteConfig, utc: string | null | undefined, fmt = 'EEE yyyy-MM-dd HH:mm'): string {
  if (!utc) return '—';
  const d = DateTime.fromISO(utc, { zone: 'utc' }).setZone(cfg.timeZone);
  return d.isValid ? `${d.toFormat(fmt)} ${d.offsetNameShort}` : '—';
}
