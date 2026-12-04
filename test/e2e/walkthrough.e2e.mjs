// UI walkthrough, as a manager would use the app with no instructions:
//   find the top issue → understand the week's coverage → open the original record → ask a follow-up
//   → export the briefing PDF and check the highlights fit on one page.
// Runs against the dev build (default) or an INSTALLED app: APP_EXE=<path to the app executable>.
// Usage: node test/e2e/walkthrough.e2e.mjs <outDir>   (needs npm run build, npm run relay:build, dist/seed-walkthrough.cjs)
import { createRequire } from 'node:module';
const req = createRequire(import.meta.url);
const { _electron: electron } = req('playwright');
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = path.resolve(process.argv[2] ?? 'test-results/walkthrough');
fs.mkdirSync(out, { recursive: true });
const tmp = fs.realpathSync(os.tmpdir());
const AI = process.env.WALK_AI === '1';
// With real Ollama the wording varies; the facts it must keep (IDs, counts, honesty) are checked instead.
const either = (exact, grounded) => (AI ? grounded : exact);
const results = { app: process.env.APP_EXE ? 'installed' : 'dev build', platform: process.platform, ai: AI, steps: [], answers: [] };
const step = (name, ok, detail) => { results.steps.push({ name, ok, detail }); console.log(`[walk] ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) throw new Error(`${name}: ${detail}`); };
const TOKEN = 'walkthrough-feed-token-0123456789abcdef';

const relayDir = fs.mkdtempSync(path.join(tmp, 'walk-relay-'));
const relay = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/relay.cjs'], { env: { ...process.env, FEED_TOKEN: TOKEN, PORT: '4793', HOST: '127.0.0.1', RELAY_DB: path.join(relayDir, 'r.sqlite'), RELAY_LABEL: 'E2E TEST relay — synthetic data only' }, stdio: 'inherit' });
const base = 'http://127.0.0.1:4793';
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* retry */ } await new Promise((r) => setTimeout(r, 200)); }

let app;
try {
  const dd = fs.mkdtempSync(path.join(tmp, 'walk-data-'));
  const seed = JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/seed-walkthrough.cjs', dd, base], { encoding: 'utf8' }).trim().split('\n').pop());
  console.log('[walk] seeded', JSON.stringify(seed));
  const ud = fs.mkdtempSync(path.join(tmp, 'walk-ud-'));
  const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const env = { ...process.env, DSV_OPS_DATA_DIR: dd, DSV_RELAY_TOKEN: TOKEN };
  app = process.env.APP_EXE
    ? await electron.launch({ executablePath: process.env.APP_EXE, args: [`--user-data-dir=${ud}`, ...sandbox], env })
    : await electron.launch({ executablePath: req('electron'), args: ['.', `--user-data-dir=${ud}`, ...sandbox], env, cwd: process.cwd() });
  const w = await app.firstWindow();
  await w.setViewportSize({ width: 1360, height: 900 }).catch(() => {});
  const shot = (name) => w.screenshot({ path: path.join(out, `${name}.png`) });
  // Save dialogs answer with a fixed path, as if the user clicked Save.
  const pdfPath = path.join(out, 'briefing-week-to-date.pdf');
  await app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, pdfPath);

  // The app's own cycle (normally every 5 min) builds coverage, live briefings and any due final weekly.
  await w.evaluate(() => window.dsv.call('runCycle'));
  await w.evaluate(() => { location.hash = '/briefing'; });
  await w.reload();

  // 1) Briefing is the first screen; the top bullet is the highest-priority finding.
  await w.waitForSelector('.brief-box', { timeout: 30_000 });
  const lines = await w.locator('.brief-line').allInnerTexts();
  step('Briefing is the first screen, three labelled bullets', lines.length === 3 && /^NEEDS ATTENTION/i.test(lines[0]) && /^COVERAGE/i.test(lines[1]) && /^WHAT CHANGED/i.test(lines[2]), lines.map((l) => l.replace(/\s+/g, ' ').slice(0, 140)).join(' | '));
  results.briefingWording = (await w.locator('.card-h, .card header, .card').first().innerText()).match(/Worded by local AI[^\n]*|Template wording[^\n]*/)?.[0] ?? null;
  step('Top finding is the urgent gate problem with when and owner', either(/URGENT: Site gates — Gate 2 barrier arm sticks open \(TEST\)\. Reported .*; (no owner recorded|owner .*);/.test(lines[0].replace(/\s+/g, ' ')), /gate/i.test(lines[0]) && lines[0].includes(seed.gateIssue)), lines[0].replace(/\s+/g, ' ').slice(0, 220));
  step('Freshness is visible', /Up to date|Checked \d+ min ago/.test(await w.locator('.fresh').innerText()), (await w.locator('.fresh').innerText()).replace(/\s+/g, ' '));
  await shot('01-briefing-today');

  // 2) Week to date: coverage at a glance
  await w.getByRole('tab', { name: 'Week to date' }).click();
  await w.waitForTimeout(300);
  const wk = (await w.locator('.brief-line').allInnerTexts()).map((l) => l.replace(/\s+/g, ' '));
  const kpis = (await w.locator('.kpis .kpi').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  step('Week to date shows coverage counts with the same labels', kpis.length === 6 && /Expected shifts/.test(kpis[0]) && /Submitted/.test(kpis[1]) && /Missing/.test(kpis[2]) && /Still due/.test(kpis[5]), kpis.join(' | '));
  step('Coverage line says submitted of due and what is still due', either(/shifts? (due so far )?submitted/.test(wk[1] + wk[0]), /\d+ of \d+/.test(wk[1])), wk[1]);
  step('What changed says the lighting problem happened before', either(/happened before: .*Exterior lights/i.test(wk.join(' ')), /light/i.test(wk[2])), wk[2]);
  await shot('02-briefing-week-to-date');

  // 3) Find the top issue on the Issues page
  await w.getByRole('link', { name: /Issues needing attention/ }).first().click();
  await w.waitForSelector('h1:has-text("Issues needing attention")');
  const first = (await w.locator('table.tbl tbody tr').first().innerText()).replace(/\s+/g, ' ');
  step('Issues page lists the urgent gate issue first, in plain words', /Designated site gates/.test(first) && /Gate 2 barrier arm sticks open/.test(first), first.slice(0, 200));
  await shot('03-issues');

  // 4) Open the original record from the briefing
  await w.getByRole('link', { name: 'Briefing', exact: true }).click();
  await w.waitForSelector('.brief-box');
  await w.locator('.brief-line').first().locator(`a.ref:has-text("${seed.gate}")`).first().click();
  await w.waitForSelector(`h1:has-text("${seed.gate}")`);
  const rec = (await w.locator('main').innerText()).replace(/\s+/g, ' ');
  step('Opening the source link shows the original record', /Gate 2 barrier arm sticks open/.test(rec) && /Raw|Original|raw/i.test(rec), `${seed.gate}`);
  await shot('04-original-record');

  // 5) Ask, with follow-ups
  await w.getByRole('link', { name: 'Ask', exact: true }).click();
  const askQ = async (q) => {
    const before = await w.locator('.bubble.a').count();
    await w.fill('#askq', q); await w.press('#askq', 'Enter');
    await w.waitForFunction((n) => document.querySelectorAll('.bubble.a:not(.muted)').length > n && !document.querySelector('.bubble.a.muted'), before, { timeout: 120_000 });
    const text = (await w.locator('.bubble.a').last().innerText()).replace(/\s+/g, ' ');
    results.answers.push({ q, text, mode: /Worded by local AI/.test(text) ? 'ollama' : 'computed' });
    return text;
  };
  const a1 = await askQ('What needs my attention right now?');
  step('Ask: what needs my attention', either(/unresolved issue/.test(a1) && /Site gates/.test(a1), a1.includes(seed.gateIssue)) && /Sources:/.test(a1), a1.slice(0, 200));
  const a2 = await askQ('What was done about it?');
  step('Ask follow-up: what was done about it (keeps the subject)', either(/Holding gate closed manually|technician booked/i.test(a2), /gate/i.test(a2) && /Sources:/.test(a2)), a2.slice(0, 220));
  const a3 = await askQ('Has the lighting issue happened before?');
  step('Ask: has the lighting issue happened before', either(/2 separate cases/.test(a3) && /happened before/i.test(a3), /\b2\b|two/i.test(a3) && /Sources:/.test(a3)), a3.slice(0, 200));
  const a4 = await askQ("Which shifts didn't submit last weekend?");
  step("Ask: which shifts didn't submit last weekend", a4.includes(seed.missing) && either(/Did not submit \(1\)/.test(a4), true), a4.slice(0, 200));
  const a5 = await askQ('Was a forklift damaged in bay 12?');
  step('Ask: honest when the records do not say', either(/do not establish/.test(a5), true) && /Not established/.test(a5), a5.slice(0, 160));
  await w.evaluate(() => window.scrollTo(0, 0));
  await shot('05-ask');
  await w.locator('.bubble.a').nth(1).locator('a.ref').first().click();
  await w.waitForTimeout(500);
  await shot('06-ask-source-opened');
  step('A source link in an answer opens the record or issue', /DSV-/.test(await w.locator('h1').first().innerText()) || /Issues needing attention/.test(await w.locator('h1').first().innerText()), await w.locator('h1').first().innerText());

  // 6) Export PDF of the week-to-date briefing and check it
  await w.getByRole('link', { name: 'Briefing', exact: true }).click();
  await w.getByRole('tab', { name: 'Week to date' }).click();
  await w.getByRole('button', { name: 'Export PDF' }).click();
  for (let i = 0; i < 60 && !fs.existsSync(pdfPath); i++) await w.waitForTimeout(250);
  step('Export PDF saved a file', fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 5000, pdfPath);
  let pages = null;
  try { pages = Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [pdfPath], { encoding: 'utf8' }))[1]); } catch { const m = /\/Type\s*\/Pages\b[^]*?\/Count\s+(\d+)/.exec(fs.readFileSync(pdfPath, 'latin1')); pages = m ? Number(m[1]) : null; }
  step('The PDF is one page', pages === 1, `${pages} page(s)`);
  try { execFileSync('pdftoppm', ['-png', '-r', '110', '-singlefile', pdfPath, path.join(out, '07-pdf-page1')]); } catch { /* optional on runners without poppler */ }
  results.ok = true;
} catch (e) {
  results.ok = false; results.error = String(e?.message ?? e);
  console.error('[walk] FAILED', e);
} finally {
  fs.writeFileSync(path.join(out, 'walkthrough.json'), JSON.stringify(results, null, 2));
  await app?.close().catch(() => {});
  relay.kill();
}
process.exit(results.ok ? 0 : 1);
