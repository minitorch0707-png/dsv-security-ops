import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECKS } from '../src/core/form-schema';
import { slotsForServiceRange } from '../src/core/roster';
import { exceptionAction, ingest } from '../src/store/pipeline';
import { getHandover, maybeBuildHandover } from '../src/store/handover';
import { openRuntime } from '../src/worker/runtime';
import { DEFAULT_EMAIL, queueBriefingEmails } from '../src/worker/email';
import { writeFollowupLog } from '../src/worker/followupLog';
import { envelope } from '../fixtures/synthetic';

const form = (rt: ReturnType<typeof openRuntime>, id: string, date: string, shift: string, submittedUtc: string, extra: Record<string, string>) => {
  const s = slotsForServiceRange(rt.site, date, date).find((x) => x.shiftType === shift)!;
  const answers: Record<string, string> = { guard_name: `Guard ${id} (TEST)`, submission_type: 'start_checklist', shift_start_date: s.startLocalDate, shift_type: shift, attestation: 'confirmed',
    ...Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good'])), ...extra };
  return ingest(rt.db, rt.site, envelope({ responseId: id, upn: `${id}@example.test`, name: `Guard ${id} (TEST)`, submittedUtc, answers }));
};

describe('morning handover, deficiency alerts and the follow-up log', () => {
  it('builds the handover once at 06:00 from the overnight forms, alerts each new deficiency, and logs how it was closed', async () => {
    process.env.DSV_OPS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ho-'));
    const rt = openRuntime('dsv', { dbFile: ':memory:' });
    rt.defaultFormsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ho-forms-'));
    const a = structuredClone(rt.app); a.email = { ...DEFAULT_EMAIL, enabled: true, to: 'me@example.test', supervisorTo: 'sup@example.test', enabledAtUtc: '2026-12-01T00:00:00Z' }; rt.saveApp(a, 't');

    // afternoon shift: all good, one check not done; overnight: camera out
    form(rt, 'pm', '2026-12-01', 'weekday_afternoon', '2026-12-01T23:30:00Z', { 'check.yard_and_barriers': 'not_applicable', 'why.yard_and_barriers': 'At the desk all shift (TEST)', other_notes: 'Quiet (TEST)' });
    form(rt, 'ov', '2026-12-01', 'weekday_overnight', '2026-12-02T10:30:00Z', { 'check.cctv': 'issue_found', 'note.cctv': 'Camera 2 north gate no picture (TEST)', 'sev.cctv': 'outage', followup_action: 'Told the supervisor by radio', followup_told: 'yes' });

    expect(maybeBuildHandover(rt.db, rt.site, { nowUtc: '2026-12-02T10:59:00Z', time: '06:00', env: 'dsv' })).toBeNull(); // 05:59 Toronto: not yet
    const h = maybeBuildHandover(rt.db, rt.site, { nowUtc: '2026-12-02T11:01:00Z', time: '06:00', env: 'dsv' })!;
    expect(h.date).toBe('2026-12-02');
    expect(h.counts).toMatchObject({ forms: 2, deficiencies: 1, urgent: 1 });
    expect(h.html).toContain('Camera 2 north gate no picture (TEST)');
    expect(h.html).toContain('At the desk all shift (TEST)');
    expect(h.html).toContain('Quiet (TEST)');
    expect(maybeBuildHandover(rt.db, rt.site, { nowUtc: '2026-12-02T15:00:00Z', time: '06:00', env: 'dsv' })).toBeNull(); // once a day
    expect(getHandover(rt.db)!.date).toBe('2026-12-02');

    const q = queueBriefingEmails(rt, { now: '2026-12-02T11:01:00Z', newForms: 0, liveRebuilt: [], published: [], handover: h });
    expect(q).toBe(2); // the camera alert to me + the handover to the supervisor
    const mails = rt.db.prepare("SELECT notification_key k, payload_json p FROM notification_outbox WHERE channel = 'email' ORDER BY k").all() as any[];
    const alert = JSON.parse(mails.find((m) => m.k.startsWith('email:alert:')).p);
    expect(alert.to).toEqual(['me@example.test']);
    expect(alert.subject).toMatch(/^URGENT: /);
    expect(alert.html).toContain('Camera 2 north gate no picture (TEST)');
    const ho = JSON.parse(mails.find((m) => m.k.startsWith('email:handover:')).p);
    expect(ho.to).toEqual(['sup@example.test']);
    expect(queueBriefingEmails(rt, { now: '2026-12-02T11:06:00Z', newForms: 0, liveRebuilt: [], published: [] })).toBe(0); // never twice

    // closing the loop shows in the follow-up log
    const ex = rt.db.prepare("SELECT id FROM exceptions WHERE check_key = 'cctv'").get() as any;
    exceptionAction(rt.db, ex.id, 'acknowledge', 'manager', {}, () => '2026-12-02T12:00:00Z');
    exceptionAction(rt.db, ex.id, 'resolve', 'manager', { note: 'Service came in; power to camera 2 restored (TEST)' }, () => '2026-12-03T15:00:00Z');
    const w = await writeFollowupLog(rt, '2026-12-03T16:00:00Z');
    expect(w.written).toBe(true);
    const log = fs.readFileSync(w.file!, 'utf8');
    expect(log).toContain('Camera 2 north gate no picture (TEST)');
    expect(log).toContain('Service came in; power to camera 2 restored (TEST)');
    expect(log).toContain('Closed');
    expect(fs.readFileSync(path.join(rt.defaultFormsDir, 'Follow-up log.csv'), 'utf8')).toContain('power to camera 2 restored');
    expect((await writeFollowupLog(rt, '2026-12-03T16:05:00Z')).written).toBe(false); // unchanged: not rewritten
    rt.close();
  });
});
