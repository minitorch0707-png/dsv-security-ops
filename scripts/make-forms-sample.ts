/**
 * Writes samples/forms-export-SAMPLE.xlsx: a clearly labelled SAMPLE shaped like a Microsoft Forms
 * "Open in Excel" download, so the Import button can be tried without a real form. It is NOT a real
 * Forms export (it is written by this repo's test helper) and is never loaded by the app itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DateTime } from 'luxon';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { slotsForServiceRange } from '../src/core/roster';
import { CHECKS, QUESTIONS, SHIFT_TYPES } from '../src/core/form-schema';
import { buildXlsx } from '../test/helpers/xlsx-writer';

const title = (k: string) => QUESTIONS.find((q) => q.key === k)!.title;
const HEAD = ['ID', 'Start time', 'Completion time', 'Email', 'Name', title('guard_name'), title('submission_type'), title('shift_start_date'), title('shift_type'), ...CHECKS.map((c) => title(`check.${c.key}`)), title('has_issue'), title('affected_checks'), title('issue_details'), title('urgency'), title('outage_category'), title('immediate_action'), title('action_state'), title('management_notified'), title('attestation')];
const serial = (utcMs: number) => (utcMs - Date.UTC(1899, 11, 30)) / 86400000;
const wallSerial = (dt: DateTime) => serial(Date.UTC(dt.year, dt.month - 1, dt.day, dt.hour, dt.minute, dt.second)); // Forms shows the account's local time
const slots = slotsForServiceRange(DEFAULT_SITE_CONFIG, '2026-11-30', '2026-12-06');
const skip = new Set(['2026-12-02/weekday_overnight', '2026-12-04/weekday_afternoon', '2026-12-06/weekend_day']);
const rows: (string | number | null)[][] = [HEAD];
let id = 1;
for (const s of slots) {
  const key = `${s.serviceDate}/${s.shiftType}`;
  if (skip.has(key)) continue;
  const start = DateTime.fromISO(s.startUtc, { zone: 'utc' }).setZone(DEFAULT_SITE_CONFIG.timeZone);
  const done = start.plus({ minutes: 4 + (id % 7) });
  const issue = key === '2026-12-01/weekday_afternoon';
  rows.push([id++, wallSerial(done.minus({ minutes: 3 })), wallSerial(done), 'anonymous', '', `Sample Guard ${String.fromCharCode(65 + (id % 4))} (SAMPLE)`, 'Start-of-shift checklist', DateTime.fromISO(s.startUtc, { zone: 'utc' }).setZone(DEFAULT_SITE_CONFIG.timeZone).toISODate()!, SHIFT_TYPES.find((t) => t.code === s.shiftType)!.label,
    ...CHECKS.map((c) => (issue && c.key === 'cctv' ? 'Issue found' : 'Good')),
    issue ? 'Yes' : 'No', issue ? 'CCTV feeds and cameras;' : null, issue ? 'cctv: camera 4 feed black (SAMPLE).' : null, issue ? 'Current outage' : null, issue ? 'CCTV / camera outage' : null, issue ? 'Told supervisor by phone (SAMPLE)' : null, issue ? 'Open' : null, issue ? 'Yes' : null, 'I confirm']);
}
const out = path.join(process.argv[2] ?? 'samples', 'forms-export-SAMPLE.xlsx');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, buildXlsx(rows, { compress: true }));
console.log(`wrote ${out}: ${rows.length - 1} responses, ${slots.length - skip.size}/${slots.length} slots covered`);
