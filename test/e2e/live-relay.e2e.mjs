// Full chain against a DEPLOYED relay (Cloudflare Worker + D1): pair with a one-time code → phone-viewport submission on the
// real form → the app's own scheduled sync picks it up (no Sync click) → record fields match → live briefings → Ask with source.
// Usage: RELAY_URL=https://… PAIR_CODE=XXXXX-XXXXX xvfb-run -a node test/e2e/live-relay.e2e.mjs <outDir>
import { createRequire } from 'node:module';
const { _electron: electron, chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? 'test-results/live';
fs.mkdirSync(out, { recursive: true });
const base = process.env.RELAY_URL, code = process.env.PAIR_CODE;
if (!base || !code) throw new Error('RELAY_URL and PAIR_CODE are required');
const log = (...a) => console.log('[live]', new Date().toISOString().slice(11, 19), ...a);
const shot = (p, n) => p.screenshot({ path: path.join(out, `${n}.png`) });
const tmp = process.env.TMPDIR ?? '/tmp';
const dd = fs.mkdtempSync(path.join(tmp, 'live-data-')), ud = fs.mkdtempSync(path.join(tmp, 'live-ud-'));
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--user-data-dir=${ud}`, '--password-store=basic', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...process.env, DSV_OPS_DATA_DIR: dd, DSV_RELAY_TOKEN: '', DSV_ALLOW_PLAINTEXT_KEYSTORE: '1' }, cwd: process.cwd() });
const w = await app.firstWindow();
await w.setViewportSize({ width: 1360, height: 940 }).catch(() => {});
await w.waitForSelector('h1:has-text("Briefing")');
const call = (m, p) => w.evaluate(([m, p]) => window.dsv.call(m, p), [m, p]);

const pair = await call('relayPair', { baseUrl: base, code });
log('paired:', pair.label, pair.steps.map((s) => `${s.step}=${s.ok}`).join(', '));
const reuse = await call('relayPair', { baseUrl: base, code }).then(() => 'accepted', (e) => e.message);
log('code reuse:', reuse);
await call('confirmShiftTimes', { times: await w.evaluate(async () => { const s = await window.dsv.call('setup'); const r = s.site.roster[s.site.roster.length - 1]; return Object.fromEntries(r.shifts.map((x) => [x.type, { start: x.start, durationMinutes: x.durationMinutes }])); }), acceptGaps: true });
await w.evaluate(() => (location.hash = '/setup')); await w.waitForSelector('text=Open form'); await shot(w, '01-paired-qr');

// phone submission on the real hosted form
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const browser = await chromium.launch();
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await phone.goto(base + '/f');
await phone.fill('input[name=guard_name]', 'CI Robot (TEST SUBMISSION)');
await phone.getByLabel('Start-of-shift checklist', { exact: true }).check();
await phone.fill('input[name=shift_start_date]', today);
await phone.getByLabel('Weekday afternoon', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
for (const g of await phone.locator('.q.status:has(input[type=radio])').all()) await g.getByLabel('Good', { exact: true }).check();
await phone.locator('#q-check_site_gates').getByLabel('Issue found', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('Yes', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
await phone.locator('#q-affected_checks').getByLabel('Designated site gates', { exact: true }).check();
await phone.fill('textarea[name=issue_details]', 'Gate 2 arm sticks (CI test).');
await phone.locator('#q-urgency').getByLabel('Current outage', { exact: true }).check();
await phone.locator('#q-outage_category').getByLabel('Gate damage or failure', { exact: true }).check();
await phone.fill('textarea[name=immediate_action]', 'Reported to supervisor.');
await phone.locator('#q-action_state').getByLabel('Open', { exact: true }).check();
await phone.locator('#q-management_notified').getByLabel('Pending', { exact: true }).check();
await phone.fill('textarea[name=skipped_explanation]', 'All checks done.');
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('I confirm', { exact: true }).check();
const submittedAt = new Date().toISOString();
await phone.getByRole('button', { name: 'Submit' }).click();
await phone.waitForSelector('text=Received');
await shot(phone, '02-phone-received');
log('phone receipt:', (await phone.locator('.receipt').innerText()).replace(/\n/g, ' | '));

// wait for the app's OWN scheduled cycle (no Sync/Import click)
const t0 = Date.now(); let ov;
for (;;) { ov = await call('overview'); if (ov.records > 0 && ov.live.daily) break; if (Date.now() - t0 > 7 * 60_000) throw new Error('not received automatically within 7 minutes'); await new Promise((r) => setTimeout(r, 10_000)); }
log(`arrived automatically after ${Math.round((Date.now() - t0) / 1000)} s; source=${JSON.stringify(ov.sources)} lastSync=${ov.health.sync.lastSuccessUtc}`);
const recs = await call('search', { q: 'DSV' });
const rec = await call('record', { id: recs.reports[0].id });
const a = rec.intake.answers;
const check = { guard: a.guard_name, shift: a.shift_type, date: a.shift_start_date, siteGates: a['check.site_gates'], transport: rec.intake.transport, identity: rec.intake.identity_source, submittedUtc: rec.intake.submitted_at_utc, submittedSource: rec.intake.submitted_at_source, deltaSec: Math.round((Date.parse(rec.intake.submitted_at_utc) - Date.parse(submittedAt)) / 1000) };
log('record:', rec.report.display_id, JSON.stringify(check));
if (check.shift !== 'weekday_afternoon' || check.siteGates !== 'issue_found' || check.transport !== 'hosted-form' || Math.abs(check.deltaSec) > 120) throw new Error('record fields do not match');
await w.evaluate(() => (location.hash = '/briefing')); await w.reload(); await w.waitForSelector('.brief-box'); await w.waitForTimeout(800); await shot(w, '03-overview-live');
await w.evaluate((id) => (location.hash = `/report/${id}`), rec.report.id); await w.waitForTimeout(1200); await shot(w, '04-record');

const ans = await call('ask', { question: 'What issue did CI Robot report?' });
log('ask:', ans.mode, ans.established, ans.sources.map((s) => s.displayId).join(','), '|', ans.answer.slice(0, 200).replace(/\n/g, ' '), ans.fallbackReason ?? '');
if (!ans.sources.some((s) => s.id === rec.report.id)) throw new Error('chat answer does not cite the record');
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ relay: base, label: pair.label, codeReuse: reuse, record: rec.report.display_id, check, ask: ans, arrivedAfterSec: Math.round((Date.now() - t0) / 1000) }, null, 2));
await browser.close(); await app.close();
console.log('LIVE CHAIN OK');
