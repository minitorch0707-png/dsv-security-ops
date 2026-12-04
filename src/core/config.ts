import type { ShiftType } from './form-schema';

/**
 * Site + roster + rules configuration. Everything here is editable and versioned.
 * All clock times in the seeded roster are SYNTHETIC EXAMPLES pending DSV confirmation
 * (see docs/GO_LIVE_CHECKLIST.md).
 */

export type ShiftDef = {
  type: ShiftType;
  /** Two-character display suffix used in report IDs: DSV-BRA-20261203-01 */
  code: string;
  label: string;
  /** Local wall-clock start, HH:MM */
  start: string;
  /** Wall-clock duration in minutes (DST nights are 1h longer/shorter in real time). */
  durationMinutes: number;
  /** ISO weekdays (1=Mon..7=Sun) on which this shift STARTS, in site-local time. */
  startWeekdays: number[];
  /**
   * Attribution rule: service date = local start date + offset. Pilot convention: overnights
   * belong to the day they end in (Sunday-start weekday overnight → Monday; Friday-start
   * weekend overnight → Saturday).
   */
  serviceDateOffsetDays: number;
};

export type RosterOverride = {
  id: string;
  /** Local service date YYYY-MM-DD */
  serviceDate: string;
  shiftType: ShiftType;
  action: 'cancel' | 'modify' | 'add';
  reason: string;
  /** For modify/add */
  start?: string;
  startDate?: string;
  durationMinutes?: number;
  /** For add: distinguishes an exceptional extra shift (stable instance id). */
  instance?: string;
};

export type RosterVersion = {
  version: string;
  effectiveFrom: string; // inclusive local service date
  effectiveTo: string | null; // exclusive
  exampleTimes: boolean;
  shifts: ShiftDef[];
  overrides: RosterOverride[];
};

export type GraceRules = {
  /** Minutes before scheduled start a checklist is still accepted (earlier ones are flagged for review). */
  earlyAllowanceMinutes: number;
  /** Minutes after scheduled start before the checklist is "late"; also when Missing is flagged. */
  dueAfterStartMinutes: number;
  /** Minutes after the shift ENDS before the end-of-shift checklist is late / Missing. Default 60. */
  dueAfterEndMinutes?: number;
  /** Submissions more than this long after start are still assigned but flagged for review. */
  reviewIfLaterThanHours: number;
  /** Submissions more than this long before start are flagged (likely wrong date). */
  reviewIfEarlierThanHours: number;
};

export type AlertRules = {
  rulesVersion: string;
  /** Issue found on these checks is urgent per local policy (paper: report nonfunctioning lights promptly). */
  urgentChecks: string[];
  /** Guard-selected outage categories that route immediately. */
  urgentOutageCategories: string[];
  /** Guard urgency answers that route immediately. */
  urgentUrgencies: string[];
  /** Reminder if an urgent exception is unacknowledged this long. 0 disables. */
  ackReminderMinutes: number;
  /** Same site + same check + case still open → continuing case (deterministic grouping). */
  continueOpenCaseForSameCheck: boolean;
  routeUnsureToReview: boolean;
};

export type ReportSchedule = {
  /** ISO weekday the service week starts on. */
  weekStartsOn: number;
  /** Weekly run: local weekday + time after the final in-period shift and its grace window. */
  weeklyRunWeekday: number;
  weeklyRunTime: string;
  dailyAutoPublish: boolean;
  /** Sync older than this makes the input "stale" and holds normal automatic publication. */
  staleSyncMinutes: number;
  catchUpWeeks: number;
};

export type SiteConfig = {
  siteId: string; // BRA
  orgPrefix: string; // DSV
  displayName: string;
  timeZone: string;
  roster: RosterVersion[];
  grace: GraceRules;
  alerts: AlertRules;
  schedule: ReportSchedule;
  gateLabels: string[];
  configVersion: string;
  /** First service date tracked for coverage. null → the first week that has any intake (pilot default). */
  coverageStartDate: string | null;
};

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  siteId: 'BRA',
  orgPrefix: 'DSV',
  displayName: 'DSV Road — Brampton, ON (pilot)',
  timeZone: 'America/Toronto',
  configVersion: 'cfg-2026.12.0',
  roster: [
    {
      version: 'R2026-1',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      exampleTimes: false,
      shifts: [
        { type: 'weekday_morning', code: '01', label: 'Weekday morning', start: '07:00', durationMinutes: 480, startWeekdays: [1, 2, 3, 4, 5], serviceDateOffsetDays: 0 },
        { type: 'weekday_afternoon', code: '02', label: 'Weekday afternoon', start: '15:00', durationMinutes: 480, startWeekdays: [1, 2, 3, 4, 5], serviceDateOffsetDays: 0 },
        { type: 'weekday_overnight', code: '03', label: 'Weekday overnight', start: '23:00', durationMinutes: 480, startWeekdays: [7, 1, 2, 3, 4], serviceDateOffsetDays: 1 },
        { type: 'weekend_overnight', code: 'WN', label: 'Weekend overnight', start: '23:00', durationMinutes: 720, startWeekdays: [5, 6], serviceDateOffsetDays: 1 },
        { type: 'weekend_day', code: 'WD', label: 'Weekend day', start: '11:00', durationMinutes: 720, startWeekdays: [6, 7], serviceDateOffsetDays: 0 },
      ],
      overrides: [],
    },
  ],
  grace: { earlyAllowanceMinutes: 60, dueAfterStartMinutes: 60, dueAfterEndMinutes: 60, reviewIfLaterThanHours: 72, reviewIfEarlierThanHours: 12 },
  alerts: {
    rulesVersion: 'rules-1',
    urgentChecks: ['exterior_lighting', 'cctv'],
    urgentOutageCategories: ['cctv_outage', 'lighting_outage', 'gate_failure', 'perimeter_breach', 'access_door_failure', 'other_outage'],
    urgentUrgencies: ['urgent', 'outage'],
    ackReminderMinutes: 60,
    continueOpenCaseForSameCheck: true,
    routeUnsureToReview: true,
  },
  schedule: { weekStartsOn: 1, weeklyRunWeekday: 1, weeklyRunTime: '13:00', dailyAutoPublish: false, staleSyncMinutes: 120, catchUpWeeks: 4 },
  gateLabels: ['Gate 1 (example label)', 'Gate 2 (example label)'],
  coverageStartDate: null,
};

export function shiftDefFor(cfg: SiteConfig, rosterVersion: string, type: ShiftType): ShiftDef | undefined {
  return cfg.roster.find((r) => r.version === rosterVersion)?.shifts.find((s) => s.type === type);
}
