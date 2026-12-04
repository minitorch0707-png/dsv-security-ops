// End-to-end (Linux/CI): phone-viewport submission on the hosted form (local relay) → desktop app syncs →
// live daily + week-to-date briefings appear automatically → Ask chat → archive export content.
// Usage: xvfb-run -a node test/e2e/desktop.e2e.mjs <outDir>   (needs `npm run build` and `npm run relay:build`)
import { createRequire } from 'node:module';
const { _electron: electron, chromium } = createRequire(import.meta.url)('playwright');
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? 'test-results';
fs.mkdirSync(out, { recursive: true });
const tmp = process.env.TMPDIR ?? '/tmp';
const log = (...a) => console.log('[e2e]', ...a);
const shot = async (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const TOKEN = 'e2e-feed-token-0123456789abcdef012345';

// 1) the relay (same handler as the Cloudflare Worker) on a local port
const relay = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/relay.cjs'], { env: { ...process.env, FEED_TOKEN: TOKEN, PORT: '4791', HOST: '127.0.0.1', RELAY_DB: path.join(fs.mkdtempSync(path.join(tmp, 'e2e-relay-')), 'r.sqlite') }, stdio: 'inherit' });
const base = 'http://127.0.0.1:4791';
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* retry */ } await new Promise((r) => setTimeout(r, 200)); }

try {
  // 2) the shipped app, empty archive
  const dd = fs.mkdtempSync(path.join(tmp, 'dsv-e2e-live-'));
  const ud = fs.mkdtempSync(path.join(tmp, 'dsv-ud-live-'));
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--user-data-dir=${ud}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...process.env, DSV_OPS_DATA_DIR: dd, DSV_RELAY_TOKEN: TOKEN }, cwd: process.cwd() });
  const w = await app.firstWindow();
  await w.setViewportSize({ width: 1360, height: 940 }).catch(() => {});
  await w.waitForSelector('text=Status');
  const empty = await w.evaluate(async () => { const o = await window.dsv.call('overview'); return { env: o.environment, briefing: o.briefing, records: o.records, live: o.live, configured: o.relay.configured }; });
  if (empty.env !== 'dsv' || empty.briefing || empty.records !== 0 || empty.configured || empty.live.daily) throw new Error('must start empty: ' + JSON.stringify(empty));
  await w.waitForSelector('text=hosted form is not set up yet');
  await shot(w, '01-empty-not-configured');

  // 3) connect (Setup → Hosted form): connection test, then the QR immediately
  const t = await w.evaluate((b) => window.dsv.call('relayTest', { baseUrl: b }), base);
  if (!t.ok) throw new Error('relay test failed: ' + JSON.stringify(t));
  await w.evaluate((b) => window.dsv.call('relaySave', { baseUrl: b }), base);
  const bad = await w.evaluate((b) => window.dsv.call('relayTest', { baseUrl: b, token: 'wrong-wrong-wrong-wrong-wrong-wrong' }), base);
  if (bad.ok) throw new Error('a wrong key must fail the test');
  await w.evaluate(() => (location.hash = '/setup'));
  await w.waitForSelector('text=Open form'); await w.waitForSelector('text=Copy link'); await w.waitForSelector('text=Print QR');
  await shot(w, '02-setup-qr');
  // confirm shift times so lateness can be judged
  await w.evaluate(async () => { const s = await window.dsv.call('setup'); const r = s.site.roster[s.site.roster.length - 1]; await window.dsv.call('confirmShiftTimes', { times: Object.fromEntries(r.shifts.map((x) => [x.type, { start: x.start, durationMinutes: x.durationMinutes }])), acceptGaps: true }); });

  // 4) phone submission through the real form UI (phone viewport)
  const browser = await chromium.launch();
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.goto(base + '/f');
  await phone.waitForSelector('text=Section A');
  await phone.fill('input[name=guard_name]', 'E2E Guard (TEST SUBMISSION)');
  await phone.getByLabel('Start-of-shift checklist', { exact: true }).check();
  await phone.fill('input[name=shift_start_date]', new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }));
  await phone.getByLabel('Weekday afternoon', { exact: true }).check();
  await shot(phone, '03-phone-section-a');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.waitForSelector('text=Section B');
  for (const g of await phone.locator('.q.status:has(input[type=radio])').all()) await g.getByLabel('Good', { exact: true }).check();
  await phone.locator('#q-check_site_gates').getByLabel('Issue found', { exact: true }).check();
  await shot(phone, '04-phone-section-b');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByLabel('Yes', { exact: true }).check();
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.waitForSelector('text=Discrepancies');
  await phone.locator('#q-affected_checks').getByLabel('Designated site gates', { exact: true }).check();
  await phone.fill('textarea[name=issue_details]', 'site_gates: Gate 2 arm does not close (test).');
  await phone.locator('#q-urgency').getByLabel('Current outage', { exact: true }).check();
  await phone.locator('#q-outage_category').getByLabel('Gate damage or failure', { exact: true }).check();
  await phone.fill('textarea[name=immediate_action]', 'none yet');
  await phone.locator('#q-action_state').getByLabel('Open', { exact: true }).check();
  await phone.locator('#q-management_notified').getByLabel('Pending', { exact: true }).check();
  await phone.fill('textarea[name=skipped_explanation]', 'All checks done.');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByLabel('I confirm', { exact: true }).check();
  await phone.getByRole('button', { name: 'Submit' }).click();
  await phone.waitForSelector('text=Received');
  await shot(phone, '05-phone-received');
  log('phone receipt:', (await phone.locator('.receipt').innerText()).replace(/\n/g, ' | '));

  // 5) automatic arrival: the app's own scheduled cycle (here triggered once) pulls it and builds the live briefings
  const cyc = await w.evaluate(() => window.dsv.call('runCycle'));
  log('cycle:', JSON.stringify({ ingested: cyc.sync.ingested, ok: cyc.sync.ok, live: cyc.liveRebuilt }));
  if (!cyc.sync.ok || cyc.sync.ingested !== 1 || !cyc.liveRebuilt?.length) throw new Error('submission did not arrive / live briefings not built');
  await w.evaluate(() => (location.hash = '/overview'));
  await w.reload();
  await w.waitForSelector('text=Live briefings');
  await w.waitForSelector('text=Daily snapshot');
  await w.waitForTimeout(800);
  await shot(w, '06-overview-live');
  const ov = await w.evaluate(() => window.dsv.call('overview'));
  if (!/LIVE SNAPSHOT/.test(ov.live.daily?.html ?? '') || !/LIVE SNAPSHOT/.test(ov.live.weekToDate?.html ?? '')) throw new Error('live daily/week-to-date missing');
  if (!/Hosted phone form \(1\)/.test(ov.sources.map((x) => `Hosted phone form (${x.c})`).join(', '))) throw new Error('record source not hosted-form');

  // 6) Ask about reports (read-only, with sources) and honest unknown
  const ans = await w.evaluate(() => window.dsv.call('ask', { question: 'Did E2E Guard report any issues?' }));
  if (!ans.established || !ans.sources.length) throw new Error('chat did not ground: ' + JSON.stringify(ans));
  const unk = await w.evaluate(() => window.dsv.call('ask', { question: 'What colour was the visitor badge in bay 12?' }));
  if (unk.established || unk.sources.length) throw new Error('chat invented an answer');
  await w.getByLabel('Ask about reports').fill('Which checks had issues?');
  await w.getByRole('button', { name: 'Ask', exact: true }).click();
  await w.waitForSelector('text=Sources:');
  await shot(w, '07-ask');

  // 7) background job status API responds (install is OS-specific and tested in CI on Windows/macOS)
  const bg = await w.evaluate(() => window.dsv.call('backgroundStatus'));
  log('background status:', JSON.stringify(bg));
  await app.close(); await browser.close();
  console.log(JSON.stringify({ ok: true }));
} finally { relay.kill(); }
