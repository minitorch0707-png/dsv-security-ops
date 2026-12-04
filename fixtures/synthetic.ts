/**
 * SYNTHETIC fixtures only. No real names, scans, signatures, event times or site notes.
 * Guards are "Guard A..E (synthetic)" at example.test addresses.
 */
import { DateTime } from 'luxon';
import type { SiteConfig } from '../src/core/config';
import { CHECKS, FORM_SCHEMA_VERSION } from '../src/core/form-schema';
import { slotsForServiceRange, type Slot } from '../src/core/roster';
import type { IntakeEnvelope } from '../src/core/types';

export const SYNTHETIC_GUARDS = [
  { upn: 'guard.a@example.test', name: 'Guard A (synthetic)' },
  { upn: 'guard.b@example.test', name: 'Guard B (synthetic)' },
  { upn: 'guard.c@example.test', name: 'Guard C (synthetic)' },
  { upn: 'guard.d@example.test', name: 'Guard D (weekend, synthetic)' },
  { upn: 'guard.e@example.test', name: 'Guard E (weekend, synthetic)' },
];

export function guardFor(shiftType: string) {
  return { weekday_morning: SYNTHETIC_GUARDS[0], weekday_afternoon: SYNTHETIC_GUARDS[1], weekday_overnight: SYNTHETIC_GUARDS[2], weekend_day: SYNTHETIC_GUARDS[3], weekend_overnight: SYNTHETIC_GUARDS[4] }[shiftType] ?? SYNTHETIC_GUARDS[0];
}

export function allGood(): Record<string, string> {
  const a: Record<string, string> = {};
  for (const c of CHECKS) a[`check.${c.key}`] = 'good';
  return a;
}

export function envelope(p: { responseId: string; upn: string; name: string; submittedUtc: string; answers: Record<string, unknown>; transport?: IntakeEnvelope['transport']; environment?: 'demo' | 'dsv' }): IntakeEnvelope {
  return {
    transport: p.transport ?? 'fixture',
    environment: p.environment ?? 'demo',
    tenantId: 'demo',
    formId: 'demo-form-v1',
    responseId: p.responseId,
    schemaVersion: FORM_SCHEMA_VERSION,
    responder: { upn: p.upn, displayName: p.name, source: 'demo_unauthenticated' },
    submittedAt: { raw: p.submittedUtc, utc: p.submittedUtc, source: 'demo_server_receipt' },
    receivedAtUtc: p.submittedUtc,
    answers: { attestation: 'confirmed', ...p.answers },
    raw: { synthetic: true, answers: p.answers },
  };
}

export function startChecklist(slot: Slot, opts: { minutesAfterStart?: number; responseId?: string; checks?: Record<string, string>; extra?: Record<string, unknown>; guard?: { upn: string; name: string } } = {}): IntakeEnvelope {
  const g = opts.guard ?? guardFor(slot.shiftType);
  const submitted = DateTime.fromISO(slot.startUtc).plus({ minutes: opts.minutesAfterStart ?? 12 }).toUTC().toISO()!;
  const checks = { ...allGood(), ...Object.fromEntries(Object.entries(opts.checks ?? {}).map(([k, v]) => [`check.${k}`, v])) };
  const anyIssue = Object.values(checks).some((v) => v === 'issue_found' || v === 'not_checked');
  return envelope({
    responseId: opts.responseId ?? `syn-${slot.serviceDate}-${slot.shiftType}`,
    upn: g.upn, name: g.name, submittedUtc: submitted,
    answers: { submission_type: 'start_checklist', shift_start_date: slot.startLocalDate, shift_type: slot.shiftType, ...checks, has_issue: anyIssue ? 'yes' : 'no', ...(opts.extra ?? {}) },
  });
}

/** Full synthetic example week: Mon 2026-11-23 .. Sun 2026-11-29 (service dates). */
export const EXAMPLE_WEEK = '2026-11-23';
export const PRIOR_WEEK = '2026-11-16';

export type FixtureWeek = { envelopes: IntakeEnvelope[]; expected: { expected: number; accepted: number; onTime: number; late: number; missing: number; incompleteInspections: number; missingSlot: string; lateSlot: string; recurringCheck: string; recurringShifts: number } };

export function syntheticExampleWeek(cfg: SiteConfig): FixtureWeek {
  const slots = slotsForServiceRange(cfg, EXAMPLE_WEEK, '2026-11-29');
  const by = (date: string, type: string) => slots.find((s) => s.serviceDate === date && s.shiftType === type)!;
  const missing = by('2026-11-25', 'weekday_afternoon');
  const late = by('2026-11-26', 'weekday_morning');
  const skipped = by('2026-11-24', 'weekday_afternoon');
  const light1 = by('2026-11-24', 'weekday_overnight'); // started Mon 23:00
  const light2 = by('2026-11-25', 'weekday_overnight'); // started Tue 23:00
  const out: IntakeEnvelope[] = [];
  for (const s of slots) {
    if (s.slotKey === missing.slotKey) continue;
    if (s.slotKey === late.slotKey) { out.push(startChecklist(s, { minutesAfterStart: s.realDurationMinutes + 125 })); continue; }
    if (s.slotKey === skipped.slotKey) {
      out.push(startChecklist(s, { checks: { loaded_trailer_security: 'not_checked' }, extra: { affected_checks: '["loaded_trailer_security"]', issue_details: 'loaded_trailer_security: yard access blocked by snow clearing (fictional).', urgency: 'routine', outage_category: 'none', immediate_action: 'none yet', action_state: 'open', management_notified: 'no', skipped_explanation: 'Yard section closed during snow clearing (fictional example).' } }));
      continue;
    }
    if (s.slotKey === light1.slotKey || s.slotKey === light2.slotKey) {
      out.push(startChecklist(s, { checks: { exterior_lighting: 'issue_found' }, extra: { affected_checks: '["exterior_lighting"]', issue_details: 'exterior_lighting: Pole L-9 (fictional asset) in the north lot is dark.', observed_time: '23:20', urgency: 'outage', outage_category: 'lighting_outage', immediate_action: 'Reported to supervisor by radio.', action_state: 'open', management_notified: 'yes', notification_ref: 'radio' } }));
      continue;
    }
    out.push(startChecklist(s));
  }
  // Transport retry of an already-delivered response (same response ID) — must not count twice.
  out.push({ ...out[0], receivedAtUtc: DateTime.fromISO(out[0].receivedAtUtc).plus({ minutes: 2 }).toISO()! });
  // Routine follow-up entries — must not fill the missing slot or change coverage.
  out.push(envelope({ responseId: 'syn-upd-patrol', ...guardFor('weekday_afternoon'), upn: guardFor('weekday_afternoon').upn, submittedUtc: DateTime.fromISO(missing.startUtc).plus({ hours: 3 }).toUTC().toISO()!, answers: { submission_type: 'shift_update', shift_start_date: missing.startLocalDate, shift_type: 'weekday_afternoon', update_kind: 'routine_patrol', update_text: 'Routine patrol completed; nothing to report (fictional).', update_attention: 'routine' } }));
  out.push(envelope({ responseId: 'syn-upd-arming', upn: guardFor('weekend_overnight').upn, name: guardFor('weekend_overnight').name, submittedUtc: DateTime.fromISO(by('2026-11-28', 'weekend_overnight').startUtc).plus({ hours: 5 }).toUTC().toISO()!, answers: { submission_type: 'shift_update', shift_start_date: by('2026-11-28', 'weekend_overnight').startLocalDate, shift_type: 'weekend_overnight', update_kind: 'building_status', update_text: 'Building armed at end of patrol (routine, fictional).', update_attention: 'routine' } }));
  out.push(envelope({ responseId: 'syn-upd-light', upn: guardFor('weekday_overnight').upn, name: guardFor('weekday_overnight').name, submittedUtc: DateTime.fromISO(light2.startUtc).plus({ hours: 4 }).toUTC().toISO()!, answers: { submission_type: 'shift_update', shift_start_date: light2.startLocalDate, shift_type: 'weekday_overnight', update_kind: 'corrective_action', update_text: 'Facilities contacted about pole L-9 (fictional).', update_attention: 'routine', update_action_state: 'in_progress' } }));
  return {
    envelopes: out,
    expected: { expected: 19, accepted: 18, onTime: 17, late: 1, missing: 1, incompleteInspections: 1, missingSlot: missing.displayId, lateSlot: late.displayId, recurringCheck: 'exterior_lighting', recurringShifts: 2 },
  };
}

/** A complete, quiet prior week (19/19, no exceptions) for comparison. */
export function syntheticPriorWeek(cfg: SiteConfig): IntakeEnvelope[] {
  return slotsForServiceRange(cfg, PRIOR_WEEK, '2026-11-22').map((s) => startChecklist(s));
}
