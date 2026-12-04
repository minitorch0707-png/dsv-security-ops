// End-to-end: phone-viewport guard submission through the demo intake → desktop app shows it.
// Usage: xvfb-run -a node test/e2e/desktop.e2e.mjs <outDir>
import { createRequire } from 'node:module';
// Uses the machine's installed Playwright (CI installs it explicitly; see .github/workflows/ci.yml).
const { _electron: electron, chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? 'test-results';
fs.mkdirSync(out, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'dsv-e2e-'));
const env = { ...process.env, DSV_OPS_DATA_DIR: dataDir };
const log = (...a) => console.log('[e2e]', ...a);
const shot = async (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false });

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', '--env=demo', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env, cwd: process.cwd() });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 940 }).catch(() => {});
await win.waitForSelector('text=Overview');
log('desktop launched, data', dataDir);

// Guard submission on a phone viewport via the demo intake
const intakeUrl = await win.evaluate(() => window.dsv.call('setup').then((s) => s.demoIntakeUrl));
log('demo intake at', intakeUrl);
const browser = await chromium.launch();
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await phone.goto(intakeUrl);
await phone.waitForSelector('text=Section A');
await phone.selectOption('select', 'guard.a@example.test');
await phone.getByLabel('Start-of-shift checklist', { exact: true }).check();
await phone.fill('input[name=shift_start_date]', '2026-12-01');
await phone.getByLabel('Weekday afternoon', { exact: true }).check();
await shot(phone, '02-phone-section-a');
await phone.getByRole('button', { name: 'Next' }).click();
await phone.waitForSelector('text=Section B');
// mark all Good, then CCTV issue found and lighting not checked
for (const g of await phone.locator('.q.status:has(input[type=radio])').all()) await g.getByLabel('Good', { exact: true }).check();
await phone.locator('#q-check_site_gates').getByLabel('Issue found', { exact: true }).check();
await phone.locator('#q-check_exterior_lighting').getByLabel('Not checked', { exact: true }).check();
await shot(phone, '03-phone-section-b');
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('Yes', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
await phone.waitForSelector('text=Discrepancies');
await phone.locator('#q-affected_checks').getByLabel('Designated site gates', { exact: true }).check();
await phone.fill('textarea[name=issue_details]', 'site_gates: Gate 2 (example label) arm does not close.');
await phone.locator('#q-urgency').getByLabel('Current outage', { exact: true }).check();
await phone.locator('#q-outage_category').getByLabel('Gate damage or failure', { exact: true }).check();
await phone.fill('textarea[name=immediate_action]', 'none yet');
await phone.locator('#q-action_state').getByLabel('Open', { exact: true }).check();
await phone.locator('#q-management_notified').getByLabel('Pending', { exact: true }).check();
await phone.fill('textarea[name=skipped_explanation]', 'Lighting check not finished before handover (fictional).');
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('I confirm', { exact: true }).check();
await phone.getByRole('button', { name: 'Submit' }).click();
await phone.waitForSelector('text=DEMO RECEIPT');
await shot(phone, '04-phone-receipt');
const receipt = await phone.locator('.receipt').innerText();
log('receipt:', receipt.replace(/\n/g, ' | '));

// Same guard, a second, different shift
await phone.getByRole('button', { name: 'Start another entry' }).click();
await phone.getByLabel('Start-of-shift checklist', { exact: true }).check();
await phone.fill('input[name=shift_start_date]', '2026-12-02');
await phone.getByLabel('Weekday morning', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
for (const g of await phone.locator('.q.status:has(input[type=radio])').all()) await g.getByLabel('Good', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('No', { exact: true }).check();
await phone.getByRole('button', { name: 'Next' }).click();
await phone.getByLabel('I confirm', { exact: true }).check();
await phone.getByRole('button', { name: 'Submit' }).click();
await phone.waitForSelector('text=DEMO RECEIPT');
const receipt2 = await phone.locator('.receipt').innerText();
log('receipt2:', receipt2.replace(/\n/g, ' | '));
if (!/Status: accepted/.test(receipt) || !/Status: accepted/.test(receipt2)) throw new Error('expected both distinct-shift submissions to be accepted');
// Network retry of the same submission id is idempotent
const dup = await phone.evaluate(async () => { const r = await fetch('/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: '11111111-2222-4333-8444-555555555555', demoUser: 'guard.b@example.test', answers: { submission_type: 'shift_update', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon', update_kind: 'routine_patrol', update_text: 'patrol ok', update_attention: 'routine', attestation: 'confirmed' } }) }); const a = await r.json(); const r2 = await fetch('/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: '11111111-2222-4333-8444-555555555555', demoUser: 'guard.b@example.test', answers: { submission_type: 'shift_update' } }) }); return [a, await r2.json()]; });
log('retry:', JSON.stringify(dup.map((d) => ({ id: d.receiptId, duplicate: d.duplicate }))));
if (!dup[1].duplicate || dup[0].receiptId !== dup[1].receiptId) throw new Error('retry was not idempotent');

// Load synthetic data via Setup (demo control)
await win.evaluate(() => (location.hash = '/setup'));
await win.getByRole('button', { name: 'Load synthetic data' }).click();
await win.waitForSelector('text=Loaded', { timeout: 30000 });
await win.evaluate(() => (location.hash = '/overview'));
await win.waitForSelector('text=Latest weekly briefing');
await win.waitForTimeout(800);
await shot(win, '01-overview');


// Desktop sees the urgent alert and the record
await win.evaluate(() => (location.hash = '/exceptions'));
await win.waitForSelector('text=Designated site gates: issue found');
await shot(win, '05-exceptions');
const id = /Record: (\S+)/.exec(receipt)[1];
await win.evaluate((x) => (location.hash = `/report/${x}`), id);
await win.waitForSelector(`h1:has-text("${id}")`);
await shot(win, '06-record');
await win.evaluate(() => (location.hash = '/archive/calendar/2026-11'));
await win.waitForSelector('.cal');
await shot(win, '07-calendar');
await win.evaluate(() => (location.hash = '/reports'));
await win.waitForSelector('text=Audit trace');
await shot(win, '08-reports');
await win.evaluate(() => (location.hash = '/setup'));
await win.waitForSelector('text=Connection status');
await win.waitForSelector('text=Local AI (Ollama)');
await shot(win, '09-setup');
const alerts = fs.readFileSync(path.join(dataDir, 'environments/demo/demo-channel.jsonl'), 'utf8').trim().split('\n').length;
log('demo channel alerts delivered:', alerts);

// ---- First run: nothing is available until the person chooses Demo or Connect to DSV
const launchIso = async (extraArgs, tag) => {
  const dd = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', `dsv-e2e-${tag}-`));
  const ud = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', `dsv-ud-${tag}-`));
  const a = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--user-data-dir=${ud}`, ...extraArgs, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...process.env, DSV_OPS_DATA_DIR: dd }, cwd: process.cwd() });
  return { a, w: await a.firstWindow() };
};
{
  const { a, w } = await launchIso([], 'first');
  await w.setViewportSize({ width: 1200, height: 800 }).catch(() => {});
  await w.waitForSelector('text=Welcome to DSV Security Operations');
  await w.waitForSelector('text=Connect to DSV'); await w.waitForSelector('text=Try the demo');
  await shot(w, '10-first-run');
  const blocked = await w.evaluate(() => window.dsv.call('overview').then(() => 'allowed', (e) => e.message));
  if (!/Choose Demo or Connect to DSV first/.test(blocked)) throw new Error('first run must block reporting calls: ' + blocked);
  await a.close();
  log('first-run chooser verified; reporting blocked until a choice is made');
}
// ---- DSV environment, not signed in: Connect screen only, every record/export/settings call refused in the main process
{
  const { a, w } = await launchIso(['--env=dsv'], 'dsv');
  await w.setViewportSize({ width: 1200, height: 860 }).catch(() => {});
  await w.waitForSelector('text=Connect your DSV account');
  await shot(w, '11-connect-no-profile');
  const refused = await w.evaluate(async () => { const r = {}; for (const m of ['overview', 'publications', 'search', 'record', 'exceptions', 'outbox', 'audit', 'export', 'saveSettings', 'runCycle', 'setup', 'whoami']) r[m] = await window.dsv.call(m, {}).then(() => 'ALLOWED', (e) => /does not allow/.test(e.message) ? 'refused' : e.message); return r; });
  const bad = Object.entries(refused).filter(([, v]) => v !== 'refused');
  if (bad.length) throw new Error('unsigned DSV user reached: ' + JSON.stringify(bad));
  const connectNoProfile = await w.evaluate(() => window.dsv.call('auth.connect').then(() => 'ok', (e) => e.message));
  if (!/Import the DSV deployment profile first/.test(connectNoProfile)) throw new Error('connect without profile: ' + connectNoProfile);
  const st = await w.evaluate(() => window.dsv.call('auth.status'));
  if (st.status.authorized || st.environment !== 'dsv') throw new Error('unexpected auth status ' + JSON.stringify(st));
  await a.close();
  log('unsigned DSV session verified: 12 reporting calls refused, connect blocked without a profile');
}
await browser.close();
await app.close();
console.log(JSON.stringify({ ok: true, receipt1: id, receipt2: /Record: (\S+)/.exec(receipt2)[1], alerts }));
