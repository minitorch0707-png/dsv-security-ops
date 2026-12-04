/**
 * Seeds an app data folder with two realistic SYNTHETIC weeks dated around today, for the UI walkthrough.
 * Everything is labelled TEST; no real names or events.
 *   node dist/seed-walkthrough.cjs <dataDir> <relayUrl>
 * Story: a yard light fails last week and is fixed; it fails again this week (happened before);
 * an urgent gate problem was reported on the latest shift with a follow-up; one report is late;
 * last weekend's overnight shift never submitted.
 */
import { DateTime } from 'luxon';
import { openRuntime } from '../../src/worker/runtime';
import { slotsForServiceRange, weekStartFor, addDays } from '../../src/core/roster';
import { ingest, exceptionAction } from '../../src/store/pipeline';
import { startChecklist, envelope, guardFor } from '../../fixtures/synthetic';
import type { IntakeEnvelope } from '../../src/core/types';

const [dataDir, relayUrl] = process.argv.slice(2);
process.env.DSV_OPS_DATA_DIR = dataDir;
const rt = openRuntime('dsv');
const site = structuredClone(rt.site); site.roster.forEach((r) => (r.exampleTimes = false)); rt.saveSite(site, 'e2e');
const app = structuredClone(rt.app); app.relay = { baseUrl: relayUrl, label: 'E2E TEST relay — synthetic data only', pairedAtUtc: new Date().toISOString() }; app.sync.source = 'relay'; app.ai.enabled = process.env.WALK_AI === '1'; rt.saveApp(app, 'e2e');

const now = DateTime.utc();
const today = now.setZone(site.timeZone).toISODate()!;
const thisWeek = weekStartFor(today, site.schedule.weekStartsOn);
const lastWeek = addDays(thisWeek, -7);
const due = slotsForServiceRange(site, lastWeek, today).filter((s) => !s.cancelled && s.dueUtc <= now.toISO()!).sort((a, b) => (a.startUtc < b.startUtc ? -1 : 1));
const lastSat = addDays(lastWeek, 5);
const missing = due.find((s) => s.serviceDate === lastSat && s.shiftType === 'weekend_overnight')!;
const light1 = due.find((s) => s.serviceDate === addDays(lastWeek, 1) && s.shiftType === 'weekday_overnight')!;
const recent = due.filter((s) => s !== missing).slice(-3);
const [light2, late, gate] = recent;
const tag = (e: IntakeEnvelope) => { e.transport = 'hosted-form'; e.environment = 'dsv'; e.responder.source = 'self_reported'; e.responder.displayName = `${e.responder.displayName ?? 'Guard'} (TEST)`; return e; };
const issue = (key: string, details: string, urgency: string, category: string, action: string, state: string) => ({ checks: { [key]: 'issue_found' }, extra: { affected_checks: JSON.stringify([key]), issue_details: `${key}: ${details}`, urgency, outage_category: category, immediate_action: action, action_state: state, management_notified: 'yes' } });
const at = (iso: string) => () => iso;
const plus = (iso: string, m: number) => DateTime.fromISO(iso).plus({ minutes: m }).toUTC().toISO()!;

let n = 0;
let fixed = false;
const fixLight = () => {
  const l1 = rt.db.prepare("SELECT id FROM exceptions WHERE check_key = 'exterior_lighting' ORDER BY first_seen_utc LIMIT 1").get() as { id: string };
  exceptionAction(rt.db, l1.id, 'acknowledge', 'site.manager (TEST)', {}, at(plus(light1.startUtc, 600)));
  exceptionAction(rt.db, l1.id, 'assign', 'site.manager (TEST)', { owner: 'Facilities (TEST)', note: 'Electrician booked' }, at(plus(light1.startUtc, 610)));
  exceptionAction(rt.db, l1.id, 'resolve', 'site.manager (TEST)', { note: 'Bulb and photocell replaced on pole L-9' }, at(plus(light1.startUtc, 2 * 24 * 60)));
  fixed = true;
};
for (const s of due) {
  if (s === missing) continue;
  if (!fixed && s.startUtc > plus(light1.startUtc, 2 * 24 * 60)) fixLight();
  let e: IntakeEnvelope;
  if (s === light1 || s === light2) e = startChecklist(s, issue('exterior_lighting', 'Pole L-9, north lot, not lit (TEST)', 'outage', 'lighting_outage', 'Reported to supervisor by radio', 'open'));
  else if (s === gate) e = startChecklist(s, issue('site_gates', 'Gate 2 barrier arm sticks open (TEST)', 'outage', 'gate_failure', 'Holding gate closed manually; supervisor informed', 'open'));
  else if (s === late) e = startChecklist(s, { minutesAfterStart: s.realDurationMinutes + 120 });
  else e = startChecklist(s);
  ingest(rt.db, rt.site, tag(e), at(plus(e.submittedAt.utc, 1))); n++;
}
// Follow-up update on the gate, and a manager's fix of last week's light.
const gu = envelope({ responseId: 'walk-gate-update', ...guardFor(gate.shiftType), submittedUtc: plus(gate.startUtc, 90), answers: { submission_type: 'shift_update', shift_start_date: gate.startLocalDate, shift_type: gate.shiftType, update_kind: 'corrective_action', update_text: 'Facilities called about Gate 2; technician booked (TEST)', update_attention: 'routine', update_action_state: 'in_progress' } });
ingest(rt.db, rt.site, tag(gu), at(plus(gate.startUtc, 91)));
if (!fixed) fixLight();
const ex = rt.db.prepare("SELECT display_id FROM exceptions WHERE check_key = 'site_gates'").get() as { display_id: string };
console.log(JSON.stringify({ ingested: n + 1, today, missing: missing.displayId, gate: gate.displayId, gateIssue: ex.display_id, light2: light2.displayId, late: late.displayId }));
rt.close();
