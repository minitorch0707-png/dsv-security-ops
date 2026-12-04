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
await phone.fill('input[name=guard_name]', 'Demo Guard A (synthetic)');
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
await phone.fill('input[name=guard_name]', 'Demo Guard A (synthetic)');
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
const dup = await phone.evaluate(async () => { const r = await fetch('/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: '11111111-2222-4333-8444-555555555555', demoUser: 'guard.b@example.test', answers: { guard_name: 'Demo Guard B', submission_type: 'shift_update', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon', update_kind: 'routine_patrol', update_text: 'patrol ok', update_attention: 'routine', attestation: 'confirmed' } }) }); const a = await r.json(); const r2 = await fetch('/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: '11111111-2222-4333-8444-555555555555', demoUser: 'guard.b@example.test', answers: { submission_type: 'shift_update' } }) }); return [a, await r2.json()]; });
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
await win.waitForSelector('text=Archive status');
await win.waitForSelector('text=Local AI (Ollama)');
await shot(win, '09-setup');
const alerts = fs.readFileSync(path.join(dataDir, 'environments/demo/demo-channel.jsonl'), 'utf8').trim().split('\n').length;
log('demo channel alerts delivered:', alerts);

// ---- Live archive (the shipped default): starts empty, no demo data, import → weekly PDF
{
  const { execSync } = await import('node:child_process');
  execSync('npm run sample:forms --silent', { stdio: 'inherit' });
  const sample = path.resolve('samples/forms-export-SAMPLE.xlsx');
  const dd = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'dsv-e2e-live-'));
  const ud = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'dsv-ud-live-'));
  const a = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--user-data-dir=${ud}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...process.env, DSV_OPS_DATA_DIR: dd }, cwd: process.cwd() });
  const w = await a.firstWindow();
  await w.setViewportSize({ width: 1360, height: 940 }).catch(() => {});
  await w.waitForSelector('text=Weekly workflow');
  const empty = await w.evaluate(async () => { const o = await window.dsv.call('overview'); const s = await window.dsv.call('setup'); return { env: o.environment, briefing: o.briefing, records: s.counts.records, demoUrl: s.demoIntakeUrl, who: (await window.dsv.call('whoami')).environment }; });
  if (empty.env !== 'dsv' || empty.briefing || empty.records !== 0 || empty.demoUrl) throw new Error('live archive must start empty with no demo intake: ' + JSON.stringify(empty));
  if (await w.locator('text=Load synthetic data').count()) throw new Error('demo controls leaked into the live app');
  await shot(w, '10-live-empty');
  const first = await w.evaluate((f) => window.dsv.call('importFormsResponses', { file: f }), sample);
  const again = await w.evaluate((f) => window.dsv.call('importFormsResponses', { file: f }), sample);
  log('import:', JSON.stringify({ first: [first.rows, first.ingested, first.duplicates, first.errors.length], again: [again.rows, again.ingested, again.duplicates] }));
  if (first.ingested !== 16 || first.errors.length || again.ingested !== 0 || again.duplicates !== 16) throw new Error('import/dedup failed');
  if (!fs.readdirSync(path.join(dd, 'environments/dsv/imports')).length) throw new Error('original file not archived');
  const refused = await w.evaluate(() => window.dsv.call('weeklyPdf', { anchor: '2026-11-30' }));
  if (refused.status !== 'refused') throw new Error('publishing must be blocked until shift times are confirmed: ' + JSON.stringify(refused));
  const times = await w.evaluate(async () => { const s = await window.dsv.call('setup'); const r = s.site.roster[s.site.roster.length - 1]; return Object.fromEntries(r.shifts.map((x) => [x.type, { start: x.start, durationMinutes: x.durationMinutes }])); });
  const conf = await w.evaluate((t) => window.dsv.call('confirmShiftTimes', { times: t }), times);
  if (!conf.ok) throw new Error('confirm failed ' + JSON.stringify(conf));
  const run = await w.evaluate(() => window.dsv.call('preview', { cadence: 'weekly', anchor: '2026-11-30' }));
  log('weekly preview:', JSON.stringify({ status: run.status, summaryId: run.summaryId, mode: run.narrative?.mode }));
  const pub = { html: run.html };
  if (!/CCTV|cctv/i.test(pub.html)) throw new Error('flagged issue missing from briefing');
  if (!/Missing/i.test(pub.html)) throw new Error('missing shifts not shown');
  const modeLabel = /Deterministic template|Local AI/.exec(pub.html)?.[0];
  const pdf = await a.evaluate(async ({ BrowserWindow }, html) => { const bw = new BrowserWindow({ show: false, webPreferences: { javascript: false } }); await bw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)); const b = await bw.webContents.printToPDF({ pageSize: 'Letter', printBackground: true }); bw.destroy(); return b.toString('base64'); }, pub.html);
  const pdfBuf = Buffer.from(pdf, 'base64');
  fs.writeFileSync(path.join(out, 'weekly-briefing-live-e2e.pdf'), pdfBuf);
  const pages = (pdfBuf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  if (pages !== 1) throw new Error(`briefing PDF must be one page, got ${pages}`);
  log(`briefing PDF: 1 page, wording label "${modeLabel}", ${pdfBuf.length} bytes`);
  await w.reload();
  await w.evaluate(() => (location.hash = '/overview'));
  await w.waitForSelector('text=This week so far');
  await w.waitForSelector('text=Create weekly PDF');
  await w.waitForTimeout(600);
  await shot(w, '11-live-after-import');
  await w.evaluate(() => (location.hash = '/setup'));
  await w.waitForSelector('text=Shift times');
  await shot(w, '12-live-setup');
  await a.close();
  log('live archive verified: empty start, import, dedup, original file kept, one-page PDF');
}
await browser.close();
await app.close();
console.log(JSON.stringify({ ok: true, receipt1: id, receipt2: /Record: (\S+)/.exec(receipt2)[1], alerts }));
