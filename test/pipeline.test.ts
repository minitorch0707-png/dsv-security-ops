import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { findSlotsByStart, slotsForServiceRange } from '../src/core/roster';
import { openDb } from '../src/store/db';
import { acceptReport, applyCorrection, exceptionAction, ingest, resolveCollision } from '../src/store/pipeline';
import { evaluateCoverageExceptions, snapshotAndFacts } from '../src/store/snapshot';
import { envelope, startChecklist, syntheticExampleWeek, syntheticPriorWeek, EXAMPLE_WEEK } from '../fixtures/synthetic';

const cfg = DEFAULT_SITE_CONFIG;
const fresh = () => openDb(':memory:');
const clock = (iso: string) => () => iso;
const slot = (d: string, t: string) => slotsForServiceRange(cfg, d, d).find((s) => s.shiftType === t)!;
const q = (db: any, sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as any[];

describe('ingest', () => {
  it('same guard can report multiple shifts', () => {
    const db = fresh();
    const g = { upn: 'guard.a@example.test', name: 'Guard A (synthetic)' };
    const r1 = ingest(db, cfg, startChecklist(slot('2026-12-01', 'weekday_morning'), { guard: g }));
    const r2 = ingest(db, cfg, startChecklist(slot('2026-12-02', 'weekday_morning'), { guard: g }));
    expect([r1.status, r2.status]).toEqual(['accepted', 'accepted']);
    expect(r1.displayId).toBe('DSV-BRA-20261201-01');
    expect(q(db, 'SELECT * FROM shift_reports WHERE responder_upn = ?', g.upn)).toHaveLength(2);
  });

  it('is idempotent for the same response (transport retry)', () => {
    const db = fresh();
    const e = startChecklist(slot('2026-12-01', 'weekday_morning'));
    const a = ingest(db, cfg, e);
    const b = ingest(db, cfg, e);
    expect(b.duplicateDelivery).toBe(true);
    expect(b.reportId).toBe(a.reportId);
    expect(q(db, 'SELECT * FROM shift_reports')).toHaveLength(1);
    expect(q(db, 'SELECT delivery_count FROM intake_records')[0].delivery_count).toBe(2);
  });

  it('a second response claiming the same slot is a preserved collision that does not raise completion', () => {
    const db = fresh();
    const s = slot('2026-11-23', 'weekday_afternoon');
    const a = ingest(db, cfg, startChecklist(s, { responseId: 'r-a' }));
    const b = ingest(db, cfg, startChecklist(s, { responseId: 'r-b', minutesAfterStart: 30 }));
    expect(b.status).toBe('duplicate_review');
    expect(b.displayId).toBe('DSV-BRA-20261123-02-X2');
    let f = snapshotAndFacts(db, cfg, 'daily', '2026-11-23', '2026-11-24T23:00:00Z', 'demo').facts;
    expect(f.coverage.accepted).toBe(0);
    expect(f.coverage.duplicateReview).toBe(1);
    expect(f.coverage.receivedInputs).toBe(2);
    resolveCollision(db, s.slotKey, a.reportId!, 'First submission is complete; second was a re-send (synthetic).', 'manager@example.test');
    f = snapshotAndFacts(db, cfg, 'daily', '2026-11-23', '2026-11-24T23:00:00Z', 'demo').facts;
    expect(f.coverage.accepted).toBe(1);
    expect(q(db, "SELECT status FROM shift_reports WHERE id = ?", b.reportId)[0].status).toBe('superseded');
    expect(q(db, "SELECT * FROM audit_events WHERE action = 'collision_resolved'")).toHaveLength(1);
  });

  it('a malformed date and an off-roster shift are visible for review, never silently assigned', () => {
    const db = fresh();
    const bad = ingest(db, cfg, envelope({ responseId: 'bad-date', upn: 'g@example.test', name: 'G', submittedUtc: '2026-12-01T12:10:00Z', answers: { submission_type: 'start_checklist', shift_start_date: '12/01/2026', shift_type: 'weekday_morning', has_issue: 'no' } }));
    expect(bad.status).toBe('needs_review');
    expect(bad.issues.map((i) => i.code)).toContain('invalid_date');
    const off = ingest(db, cfg, startChecklist({ ...slot('2026-12-01', 'weekday_morning'), shiftType: 'weekend_day' } as any, { responseId: 'off' }));
    expect(off.status).toBe('needs_review');
    expect(off.issues.map((i) => i.code)).toContain('off_roster');
    expect(q(db, "SELECT * FROM exceptions WHERE kind = 'review'").length).toBeGreaterThanOrEqual(2);
  });

  it('late after-midnight report keeps its scheduled shift and week', () => {
    const db = fresh();
    const s = findSlotsByStart(cfg, '2026-11-29', 'weekday_overnight')[0]; // Sun 23:00 → Monday 11-30
    const r = ingest(db, cfg, startChecklist(s, { minutesAfterStart: s.realDurationMinutes + 1 })); // one minute after the shift ended
    const row = q(db, 'SELECT * FROM shift_reports WHERE id = ?', r.reportId)[0];
    expect(row.service_date).toBe('2026-11-30');
    expect(row.week_start).toBe('2026-11-30');
    expect(row.timeliness).toBe('late');
    expect(row.shift_start_date).toBe('2026-11-29');
  });

  it('a supplemental update never fills a missing start-of-shift slot', () => {
    const db = fresh();
    const s = slot('2026-11-25', 'weekday_afternoon');
    ingest(db, cfg, envelope({ responseId: 'u1', upn: 'g@example.test', name: 'G', submittedUtc: '2026-11-25T22:00:00Z', answers: { submission_type: 'shift_update', shift_start_date: '2026-11-25', shift_type: 'weekday_afternoon', update_kind: 'routine_patrol', update_text: 'patrol ok', update_attention: 'routine' } }));
    const f = snapshotAndFacts(db, cfg, 'daily', '2026-11-25', '2026-11-26T12:00:00Z', 'demo').facts;
    expect(f.coverage.missingSlots.map((x) => x.slotKey)).toContain(s.slotKey);
    expect(q(db, 'SELECT * FROM exceptions')).toHaveLength(0); // routine patrol → no exception
  });
});

describe('exceptions and alerts', () => {
  it('an outage alerts once per case even if the guard answered "No", and repeats are remembered', () => {
    const db = fresh();
    const s1 = slot('2026-11-24', 'weekday_overnight');
    const s2 = slot('2026-11-25', 'weekday_overnight');
    const a = ingest(db, cfg, startChecklist(s1, { checks: { exterior_lighting: 'issue_found' }, extra: { has_issue: 'no' } }));
    expect(a.alertKeys).toHaveLength(1);
    expect(a.issues.map((i) => i.code)).toContain('contradiction_no_issue_flag');
    const b = ingest(db, cfg, startChecklist(s2, { checks: { exterior_lighting: 'issue_found' } }));
    expect(b.alertKeys).toHaveLength(0); // continuing case: no second automatic alert
    const exc = q(db, "SELECT * FROM exceptions WHERE kind = 'security'");
    expect(exc).toHaveLength(1);
    expect(q(db, 'SELECT * FROM exception_occurrences WHERE exception_id = ?', exc[0].id)).toHaveLength(2);
    expect(q(db, "SELECT * FROM exceptions WHERE category = 'contradiction'")).toHaveLength(1);
  });

  it('late, mis-mapped and follow-up outages still alert; prose "all clear" never suppresses', () => {
    const db = fresh();
    const late = ingest(db, cfg, startChecklist(slot('2026-11-26', 'weekday_morning'), { minutesAfterStart: 600, checks: { cctv: 'issue_found' }, extra: { check_notes: 'All clear, everything in good order.' } }));
    expect(late.alertKeys).toHaveLength(1);
    const bad = ingest(db, cfg, envelope({ responseId: 'bad', upn: 'g@example.test', name: 'G', submittedUtc: '2026-11-26T20:00:00Z', answers: { submission_type: 'start_checklist', shift_start_date: 'not-a-date', shift_type: 'weekday_afternoon', 'check.perimeter_fence': 'issue_found', has_issue: 'yes', affected_checks: '["perimeter_fence"]', urgency: 'outage', outage_category: 'perimeter_breach', issue_details: 'x', immediate_action: 'y', action_state: 'open', management_notified: 'yes' } }));
    expect(bad.status).toBe('needs_review');
    expect(bad.alertKeys).toHaveLength(1);
    const upd = ingest(db, cfg, envelope({ responseId: 'upd', upn: 'g@example.test', name: 'G', submittedUtc: '2026-11-26T22:00:00Z', answers: { submission_type: 'shift_update', shift_start_date: '2026-11-26', shift_type: 'weekday_afternoon', update_kind: 'additional_issue', update_text: 'Gate 2 arm stuck open', update_attention: 'urgent_outage', update_outage_category: 'gate_failure' } }));
    expect(upd.alertKeys).toHaveLength(1);
    const routine = ingest(db, cfg, envelope({ responseId: 'routine', upn: 'g@example.test', name: 'G', submittedUtc: '2026-11-26T23:00:00Z', answers: { submission_type: 'shift_update', shift_start_date: '2026-11-26', shift_type: 'weekday_afternoon', update_kind: 'building_status', update_text: 'Building armed', update_attention: 'routine' } }));
    expect(routine.alertKeys).toHaveLength(0);
    expect(routine.exceptionIds).toHaveLength(0);
  });

  it('acknowledging is not closing; closing requires a note; history is traceable', () => {
    const db = fresh();
    const a = ingest(db, cfg, startChecklist(slot('2026-11-24', 'weekday_morning'), { checks: { site_gates: 'issue_found' } }));
    const id = a.exceptionIds[0];
    exceptionAction(db, id, 'acknowledge', 'mgr@example.test');
    expect(q(db, 'SELECT status FROM exceptions WHERE id = ?', id)[0].status).toBe('acknowledged');
    expect(() => exceptionAction(db, id, 'resolve', 'mgr@example.test', {})).toThrow();
    exceptionAction(db, id, 'assign', 'mgr@example.test', { owner: 'Facilities (example)', dueDate: '2026-11-30' });
    exceptionAction(db, id, 'resolve', 'mgr@example.test', { note: 'Gate hinge repaired', evidence: 'WO-123 (example)' });
    const ev = q(db, 'SELECT action FROM exception_events WHERE exception_id = ? ORDER BY id', id).map((r) => r.action);
    expect(ev).toEqual(['detected', 'acknowledge', 'assign', 'resolve']);
  });

  it('corrections preserve the original and create a traceable revision', () => {
    const db = fresh();
    const s = slot('2026-11-24', 'weekday_morning');
    const orig = ingest(db, cfg, startChecklist(s));
    const corr = ingest(db, cfg, envelope({ responseId: 'corr', upn: 'guard.a@example.test', name: 'A', submittedUtc: '2026-11-24T15:00:00Z', answers: { submission_type: 'correction', shift_start_date: '2026-11-24', shift_type: 'weekday_morning', correction_ref: orig.displayId, correction_reason: 'Wrong answer selected', correction_details: 'cctv should be Issue found' } }));
    expect(corr.displayId).toBe('DSV-BRA-20261124-01-C1');
    expect(corr.status).toBe('needs_review');
    const r = applyCorrection(db, cfg, corr.reportId, orig.reportId!, { checks: [{ key: 'cctv', status: 'issue_found' }] }, 'mgr@example.test', 'Guard correction verified');
    expect(r.alertKeys).toHaveLength(1);
    const revs = q(db, 'SELECT * FROM report_revisions WHERE report_id = ? ORDER BY revision', orig.reportId);
    expect(revs).toHaveLength(2);
    expect(JSON.parse(revs[0].normalized_json).checks.find((c: any) => c.key === 'cctv').status).toBe('good');
    expect(JSON.parse(revs[1].normalized_json).checks.find((c: any) => c.key === 'cctv').status).toBe('issue_found');
  });

  it('manager can assign an off-roster submission to a slot with rationale', () => {
    const db = fresh();
    const s = slot('2026-11-24', 'weekday_morning');
    const off = ingest(db, cfg, envelope({ responseId: 'off2', upn: 'g@example.test', name: 'G', submittedUtc: s.startUtc, answers: { submission_type: 'start_checklist', shift_start_date: '2026-11-24', shift_type: 'weekend_day', ...Object.fromEntries(cfg.roster[0].shifts.length ? [] : []), has_issue: 'no' } }));
    expect(off.status).toBe('needs_review');
    acceptReport(db, cfg, off.reportId!, 'mgr@example.test', 'Guard picked the wrong shift; weekday morning confirmed', s.slotKey);
    expect(q(db, 'SELECT status, slot_key FROM shift_reports WHERE id = ?', off.reportId)[0]).toMatchObject({ slot_key: s.slotKey });
  });
});

describe('synthetic example week (one-page fixture)', () => {
  it('produces 19 expected / 17 on time / 1 late / 1 missing / 1 incomplete inspection / 1 recurring issue on 2 shifts', () => {
    const db = fresh();
    for (const e of syntheticPriorWeek(cfg)) ingest(db, cfg, e);
    const wk = syntheticExampleWeek(cfg);
    for (const e of wk.envelopes) ingest(db, cfg, e);
    evaluateCoverageExceptions(db, cfg, EXAMPLE_WEEK, '2026-11-29', () => '2026-11-30T18:00:00Z');
    const { facts } = snapshotAndFacts(db, cfg, 'weekly', EXAMPLE_WEEK, '2026-11-30T18:00:00Z', 'demo');
    const c = facts.coverage;
    expect([c.expected, c.accepted, c.onTime, c.late, c.missing, c.incompleteInspections]).toEqual([19, 18, 17, 1, 1, 1]);
    expect(c.missingSlots[0].displayId).toBe(wk.expected.missingSlot);
    expect(c.lateSlots[0].displayId).toBe(wk.expected.lateSlot);
    const p = facts.patterns.find((x) => x.kind === 'recurring_check_issue')!;
    expect(p.count).toBe(2);
    expect(p.distinctCases).toBe(1);
    expect(facts.identification.completeness).toBe('incomplete');
    expect(facts.highlights.map((h) => h.label)).toEqual(['Needs attention', 'Coverage', 'What changed']);
    expect(facts.highlights[0].text).toMatch(/^URGENT: Exterior lights — .*Reported Mon Nov 23 \d\d:\d\d; no owner recorded; not yet acknowledged\. Plus 1 more unresolved\.$/);
    expect(facts.highlights[0].refs[0]).toMatch(/-EX-/);
    expect(facts.highlights[1].text).toMatch(/^18 of 19 expected shifts submitted; missing: Wed Nov 25 afternoon; 1 late; 1 with a check not done\. We don't know what happened on the missing shift\.$/);
    expect(facts.highlights[1].refs).toEqual([wk.expected.missingSlot]);
    expect(facts.highlights[2].text).toMatch(/^New: Exterior lights \(on 2 shifts\)\. Next: assign an owner for DSV-BRA-EX-/);
    // Retries and follow-ups did not change coverage.
    expect(c.receivedInputs).toBe(18);
    expect(q(db, "SELECT * FROM exceptions WHERE kind = 'coverage'")).toHaveLength(1);
  });

  it('a complete quiet week says so exactly', () => {
    const db = fresh();
    for (const e of syntheticPriorWeek(cfg)) ingest(db, cfg, e);
    const { facts } = snapshotAndFacts(db, cfg, 'weekly', '2026-11-16', '2026-11-23T18:00:00Z', 'demo');
    expect(facts.highlights.map((h) => h.text)).toEqual(['Nothing unresolved. No problems reported in the 19 reports received.', '19 of 19 expected shifts submitted.', 'No new, recurring or resolved issues in this period.']);
  });

  it('a partial week is never presented as all clear', () => {
    const db = fresh();
    const pri = syntheticPriorWeek(cfg);
    for (const e of pri.slice(0, 10)) ingest(db, cfg, e);
    const { facts } = snapshotAndFacts(db, cfg, 'weekly', '2026-11-16', '2026-11-23T18:00:00Z', 'demo');
    // Missing reports are the top finding when nothing is unresolved, and the "nothing reported" line says how many reports it covers.
    expect(facts.highlights[0].label).toBe('Coverage');
    expect(facts.highlights[0].text).toMatch(/^10 of 19 expected shifts submitted; missing: .* and 7 more\. We don't know what happened on the missing shifts\.$/);
    expect(facts.highlights[1].text).toBe('Nothing unresolved. No problems reported in the 10 reports received.');
    expect(facts.brief.limitedByCoverage).toBe(true);
  });
});

describe('end-of-shift form (1.2): deficiencies go straight to follow-up', () => {
  const answers = (s: ReturnType<typeof slot>, extra: Record<string, string>) => {
    const a: Record<string, string> = { guard_name: 'Guard (TEST)', submission_type: 'start_checklist', shift_start_date: s.startLocalDate, shift_type: s.shiftType, attestation: 'confirmed' };
    for (const k of ['perimeter_fence', 'loaded_trailer_security', 'exterior_dock_doors', 'personnel_access_doors', 'cctv', 'truck_security', 'unloaded_unattended_trailers', 'facility_observations', 'yard_and_barriers', 'exterior_lighting', 'site_gates']) a[`check.${k}`] = 'good';
    return { ...a, ...extra };
  };
  it('one follow-up item per flagged check, with the guard\'s note; urgent when out of service', () => {
    const db = fresh();
    const s = slot('2026-12-01', 'weekday_afternoon');
    const e = envelope({ responseId: 'se-1', upn: 'g@example.test', name: 'Guard (TEST)', submittedUtc: '2026-12-01T22:30:00.000Z', answers: answers(s, {
      'check.exterior_lighting': 'issue_found', 'note.exterior_lighting': 'Pole L-9 north lot is out (TEST)',
      'check.loaded_trailer_security': 'not_checked', 'note.loaded_trailer_security': 'Yard closed for snow clearing (TEST)',
      followup_urgency: 'outage', followup_action: 'Radioed the supervisor', followup_told: 'yes',
    }) });
    const r = ingest(db, cfg, e);
    expect(r.status).toBe('accepted');
    const ex = q(db, "SELECT check_key, urgent, title FROM exceptions WHERE kind != 'coverage' ORDER BY check_key");
    expect(ex.map((x) => x.check_key)).toEqual(expect.arrayContaining(['exterior_lighting', 'loaded_trailer_security']));
    expect(ex.find((x) => x.check_key === 'exterior_lighting').urgent).toBe(1);
    const rec = q(db, 'SELECT normalized_json FROM shift_reports WHERE id = ?', r.reportId)[0];
    expect(rec.normalized_json).toContain('Pole L-9 north lot is out (TEST)');
    expect(rec.normalized_json).toContain('Radioed the supervisor');
  });
  it('all good: no follow-up items and no review issues', () => {
    const db = fresh();
    const s = slot('2026-12-01', 'weekday_afternoon');
    const r = ingest(db, cfg, envelope({ responseId: 'se-2', upn: 'g@example.test', name: 'Guard (TEST)', submittedUtc: '2026-12-01T22:30:00.000Z', answers: answers(s, { other_notes: 'Quiet shift' }) }));
    expect(r.status).toBe('accepted');
    expect(q(db, "SELECT COUNT(*) c FROM exceptions WHERE kind = 'security'")[0].c).toBe(0);
  });
});

describe('end-of-shift form (1.3): details asked per deficiency; "not done this shift" is normal', () => {
  const answers = (s: ReturnType<typeof slot>, extra: Record<string, string>) => {
    const a: Record<string, string> = { guard_name: 'Guard (TEST)', submission_type: 'start_checklist', shift_start_date: s.startLocalDate, shift_type: s.shiftType, attestation: 'confirmed' };
    for (const k of ['perimeter_fence', 'loaded_trailer_security', 'exterior_dock_doors', 'personnel_access_doors', 'cctv', 'truck_security', 'unloaded_unattended_trailers', 'facility_observations', 'yard_and_barriers', 'exterior_lighting', 'site_gates']) a[`check.${k}`] = 'good';
    return { ...a, ...extra };
  };
  it('severity is per deficiency; a skipped check is recorded with its reason but is not a problem', () => {
    const db = fresh();
    const s = slot('2026-12-01', 'weekday_afternoon');
    const r = ingest(db, cfg, envelope({ responseId: 'se-13', upn: 'g@example.test', name: 'Guard (TEST)', submittedUtc: '2026-12-01T22:30:00.000Z', answers: answers(s, {
      'check.site_gates': 'issue_found', 'note.site_gates': 'Gate 2 arm stuck open (TEST)', 'sev.site_gates': 'outage',
      'check.exterior_dock_doors': 'issue_found', 'note.exterior_dock_doors': 'Door 14 seal torn (TEST)', 'sev.exterior_dock_doors': 'routine',
      'check.yard_and_barriers': 'not_applicable', 'why.yard_and_barriers': 'At the desk handling access all shift (TEST)',
      followup_action: 'Called the gate contractor', followup_told: 'yes', other_notes: 'Busy shift',
    }) }));
    expect(r.status).toBe('accepted');
    const ex = q(db, "SELECT check_key, urgent FROM exceptions WHERE kind = 'security' ORDER BY check_key");
    expect(ex).toEqual([{ check_key: 'exterior_dock_doors', urgent: 0 }, { check_key: 'site_gates', urgent: 1 }]);
    expect(q(db, "SELECT COUNT(*) c FROM exceptions WHERE check_key = 'yard_and_barriers'")[0].c).toBe(0);
    const n = JSON.parse(q(db, 'SELECT normalized_json FROM shift_reports WHERE id = ?', r.reportId)[0].normalized_json);
    expect(n.naReasons).toContain('At the desk handling access all shift');
    expect(n.issues.filter((i: any) => i.code === 'na_not_allowed')).toEqual([]);
    expect(n.discrepancy.details).toContain('site_gates: Gate 2 arm stuck open (TEST) (out of service now)');
  });
});
