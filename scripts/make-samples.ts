/**
 * Produces reviewable SYNTHETIC samples (never real DSV data):
 *   samples/guard-qr-DEMO.png, samples/guard-qr-sign-DEMO.html(.pdf)
 *   samples/weekly-briefing-EXAMPLE-2026-11-23.html(.pdf), samples/daily-briefing-EXAMPLE-2026-11-25.html
 * Also usable for real signage: npm run signage -- --url https://forms.office.com/r/XXXX --label "Gatehouse"
 * PDF rendering uses the preinstalled Playwright Chromium when available; otherwise HTML only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { DEFAULT_AI_CONFIG } from '../src/core/ai/ollama';
import { openDb } from '../src/store/db';
import { ingest } from '../src/store/pipeline';
import { publishPeriod } from '../src/store/publish';
import { SqliteLeaseStore } from '../src/store/state';
import { signageHtml } from '../src/main/api';
import { syntheticExampleWeek, syntheticPriorWeek, EXAMPLE_WEEK } from '../fixtures/synthetic';

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };

async function toPdf(htmlFile: string) {
  try {
    const req = createRequire(path.join(process.cwd(), 'noop.js'));
    let pw: any;
    try { pw = req('playwright'); } catch { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
    const b = await pw.chromium.launch();
    const p = await b.newPage();
    await p.goto('file://' + path.resolve(htmlFile));
    await p.pdf({ path: htmlFile.replace(/\.html$/, '.pdf'), format: 'Letter', printBackground: true, preferCSSPageSize: true });
    await b.close();
    console.log('wrote', htmlFile.replace(/\.html$/, '.pdf'));
  } catch (e) { console.warn('PDF skipped (no Playwright Chromium):', (e as Error).message.split('\n')[0]); }
}

async function signage(url: string, label: string, demo: boolean, outDir: string, base: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await QRCode.toFile(path.join(outDir, `${base}.png`), url, { errorCorrectionLevel: 'M', margin: 4, width: 1200 });
  const html = path.join(outDir, `${base}-sign.html`);
  fs.writeFileSync(html, await signageHtml(url, label, demo));
  console.log('wrote', path.join(outDir, `${base}.png`), html);
  await toPdf(html);
}

async function main() {
  if (argv[0] === 'signage') {
    const url = opt('url');
    if (!url || !/^https:\/\//.test(url)) throw new Error('--url https://forms.office.com/r/… is required');
    await signage(url, opt('label') ?? 'Guard post', false, opt('out') ?? 'signage-out', 'DSV-BRA-guard-QR');
    return;
  }
  const out = path.resolve('samples');
  await signage('http://127.0.0.1:4780/f', 'Gatehouse (example label)', true, out, 'guard-qr-DEMO');

  const cfg = DEFAULT_SITE_CONFIG;
  const db = openDb(':memory:');
  for (const e of syntheticPriorWeek(cfg)) ingest(db, cfg, e);
  for (const e of syntheticExampleWeek(cfg).envelopes) ingest(db, cfg, e);
  const common = { environment: 'demo' as const, actor: 'samples', ai: DEFAULT_AI_CONFIG, leases: new SqliteLeaseStore(db), holder: 'samples', now: () => '2026-11-30T19:00:00.000Z' };
  const w = await publishPeriod(db, cfg, { ...common, cadence: 'weekly', periodStart: EXAMPLE_WEEK, trigger: 'scheduled' });
  if (w.status !== 'published') throw new Error('weekly sample: ' + w.status);
  const wf = path.join(out, `weekly-briefing-EXAMPLE-${EXAMPLE_WEEK}.html`);
  fs.writeFileSync(wf, w.html); console.log('wrote', wf); await toPdf(wf);
  const d = await publishPeriod(db, cfg, { ...common, cadence: 'daily', periodStart: '2026-11-25', trigger: 'preview' });
  if (d.status !== 'preview') throw new Error('daily sample: ' + d.status);
  const df = path.join(out, 'daily-briefing-EXAMPLE-2026-11-25.html');
  fs.writeFileSync(df, d.html); console.log('wrote', df);
}
main().catch((e) => { console.error(e); process.exit(1); });
