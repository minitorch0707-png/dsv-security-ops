/**
 * The words used for the briefing everywhere: in the app, the PDF and Ask.
 * No Node imports: shared by the desktop renderer and the report engine.
 */
export const BRIEF_LABEL = { attention: 'Needs attention', coverage: 'Coverage', changed: 'What changed' } as const;
export type BriefKey = keyof typeof BRIEF_LABEL;

export const COVERAGE_LABEL = {
  expected: 'Expected shifts',
  submitted: 'Submitted',
  onTime: 'On time',
  late: 'Late',
  missing: 'Missing',
  review: 'Under review',
  due: 'Still due',
} as const;

export const ISSUE_STATUS_LABEL: Record<string, string> = { open: 'Not yet acknowledged', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved' };

export const SHIFT_SHORT: Record<string, string> = {
  weekday_morning: 'morning', weekday_afternoon: 'afternoon', weekday_overnight: 'overnight', weekend_day: 'weekend day', weekend_overnight: 'weekend overnight',
};

export const BRIEFING_KIND_LABEL = { daily: 'Today', weekToDate: 'Week to date', final: 'Final weekly' } as const;

/** Short check names for one-line summaries (full names stay in the detail tables). */
export const CHECK_SHORT: Record<string, string> = {
  perimeter_fence: 'Perimeter fence', loaded_trailer_security: 'Loaded trailers', exterior_dock_doors: 'Dock doors', personnel_access_doors: 'Personnel doors',
  cctv: 'CCTV', truck_security: 'Truck doors', unloaded_unattended_trailers: 'Unattended trailers', facility_observations: 'Facility check',
  yard_and_barriers: 'Yard and barriers', exterior_lighting: 'Exterior lights', site_gates: 'Site gates',
};
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
