import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG, type SiteConfig } from '../src/core/config';
import { findSlotsByStart, resolveLocal, slotsForServiceRange, validateContinuity, weekStartFor } from '../src/core/roster';

const cfg = DEFAULT_SITE_CONFIG;
const clone = (): SiteConfig => JSON.parse(JSON.stringify(cfg));

describe('roster and service periods', () => {
  it('creates 19 expected slots in a normal week with 3 per weekday and 2 per weekend day', () => {
    const s = slotsForServiceRange(cfg, '2026-11-23', '2026-11-29');
    expect(s).toHaveLength(19);
    const per = (d: string) => s.filter((x) => x.serviceDate === d).length;
    expect(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'].map(per)).toEqual([3, 3, 3, 3, 3]);
    expect(per('2026-11-28')).toBe(2);
    expect(per('2026-11-29')).toBe(2);
  });

  it('example roster tiles the week with no gaps or overlaps', () => {
    expect(validateContinuity(slotsForServiceRange(cfg, '2026-11-16', '2026-12-06'))).toEqual([]);
  });

  it('detects gaps/overlaps in an alternative 07:00/19:00 weekend roster', () => {
    const c = clone();
    const sh = c.roster[0].shifts;
    sh.find((x) => x.type === 'weekend_day')!.start = '07:00';
    sh.find((x) => x.type === 'weekend_overnight')!.start = '19:00';
    const issues = validateContinuity(slotsForServiceRange(c, '2026-11-23', '2026-11-30'));
    expect(issues.some((i) => i.kind === 'overlap')).toBe(true);
    expect(issues.some((i) => i.kind === 'gap')).toBe(true);
  });

  it('Sunday-start weekday overnight belongs to Monday; Friday-start weekend overnight belongs to Saturday', () => {
    const [sun] = findSlotsByStart(cfg, '2026-11-22', 'weekday_overnight');
    expect(sun.serviceDate).toBe('2026-11-23');
    expect(sun.weekStart).toBe('2026-11-23');
    expect(sun.displayId).toBe('DSV-BRA-20261123-03');
    const [fri] = findSlotsByStart(cfg, '2026-11-27', 'weekend_overnight');
    expect(fri.serviceDate).toBe('2026-11-28');
    expect(fri.displayId).toBe('DSV-BRA-20261128-WN');
    expect(findSlotsByStart(cfg, '2026-11-27', 'weekday_overnight')).toHaveLength(0); // Friday has no weekday overnight
  });

  it('a Saturday 12-hour day is exactly one slot', () => {
    const s = slotsForServiceRange(cfg, '2026-11-28', '2026-11-28').filter((x) => x.shiftType === 'weekend_day');
    expect(s).toHaveLength(1);
    expect(s[0].realDurationMinutes).toBe(720);
  });

  it('uses brief example IDs for weekday slots on Dec 3, 2026', () => {
    const ids = slotsForServiceRange(cfg, '2026-12-03', '2026-12-03').map((s) => s.displayId).sort();
    expect(ids).toEqual(['DSV-BRA-20261203-01', 'DSV-BRA-20261203-02', 'DSV-BRA-20261203-03']);
  });

  it('spring-forward: overnight spanning the skipped hour is 7 real hours; UTC instants are correct', () => {
    // 2026-03-08 02:00 EST → 03:00 EDT. Overnight starting Sat 03-07 23:00 is weekend.
    const [s] = findSlotsByStart(cfg, '2026-03-07', 'weekend_overnight');
    expect(s.startUtc).toBe('2026-03-08T04:00:00.000Z'); // 23:00 EST
    expect(s.endUtc).toBe('2026-03-08T15:00:00.000Z'); // 11:00 EDT
    expect(s.realDurationMinutes).toBe(660);
    expect(s.dstNote).toBe('spans_dst_change');
  });

  it('fall-back: overnight spanning the repeated hour is 9 real hours (weekday) ', () => {
    // 2026-11-01 02:00 EDT → 01:00 EST. Sunday-start weekday overnight is 2026-11-01 23:00 (after), so use weekend overnight Sat 10-31 23:00.
    const [s] = findSlotsByStart(cfg, '2026-10-31', 'weekend_overnight');
    expect(s.startUtc).toBe('2026-11-01T03:00:00.000Z');
    expect(s.endUtc).toBe('2026-11-01T16:00:00.000Z');
    expect(s.realDurationMinutes).toBe(780);
  });

  it('resolves skipped and repeated wall-clock times explicitly', () => {
    const skipped = resolveLocal('2026-03-08', '02:30', 'America/Toronto');
    expect(skipped.note).toBe('skipped');
    expect(skipped.dt.toUTC().toISO()).toBe('2026-03-08T07:30:00.000Z'); // 03:30 EDT
    const rep = resolveLocal('2026-11-01', '01:30', 'America/Toronto');
    expect(rep.note).toBe('repeated');
    expect(rep.dt.toUTC().toISO()).toBe('2026-11-01T05:30:00.000Z'); // first occurrence, EDT
  });

  it('a shift starting in the skipped hour is flagged', () => {
    const c = clone();
    c.roster[0].overrides.push({ id: 'OV-DST', serviceDate: '2026-03-08', shiftType: 'weekend_day', action: 'modify', start: '02:30', reason: 'test' });
    const s = slotsForServiceRange(c, '2026-03-08', '2026-03-08').find((x) => x.shiftType === 'weekend_day')!;
    expect(s.dstNote).toBe('start_in_skipped_hour');
  });

  it('year rollover: Thu 2026-12-31 overnight belongs to Fri 2027-01-01 and week of 2026-12-28', () => {
    const [s] = findSlotsByStart(cfg, '2026-12-31', 'weekday_overnight');
    expect(s.serviceDate).toBe('2027-01-01');
    expect(s.weekStart).toBe('2026-12-28');
    expect(s.displayId).toBe('DSV-BRA-20270101-03');
    expect(weekStartFor('2027-01-03', 1)).toBe('2026-12-28');
  });

  it('holiday override: no automatic closure; explicit cancel and add are honoured with stable IDs', () => {
    const c = clone();
    expect(slotsForServiceRange(c, '2026-12-25', '2026-12-25')).toHaveLength(3); // Christmas runs normally unless configured
    c.roster[0].overrides.push({ id: 'OV-1', serviceDate: '2026-12-25', shiftType: 'weekday_afternoon', action: 'cancel', reason: 'Holiday schedule (example)' });
    c.roster[0].overrides.push({ id: 'OV-2', serviceDate: '2026-12-25', shiftType: 'weekday_morning', action: 'add', instance: 'x1', start: '11:00', durationMinutes: 240, reason: 'Extra coverage (example)' });
    const s = slotsForServiceRange(c, '2026-12-25', '2026-12-25');
    expect(s.filter((x) => !x.cancelled)).toHaveLength(3);
    expect(s.find((x) => x.cancelled)?.shiftType).toBe('weekday_afternoon');
    expect(s.find((x) => x.instance === 'x1')?.displayId).toBe('DSV-BRA-20261225-01-X1');
  });
});
