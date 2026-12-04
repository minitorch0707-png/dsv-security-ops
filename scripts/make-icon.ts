/**
 * App icon: white DSV mark on brand navy, with clear space. PILOT TREATMENT: DSV must approve how the
 * logo may be used as an app icon (see docs/GO_LIVE_CHECKLIST.md B1). Output: build/icon.png (1024²).
 *   npm run icon
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BRAND, logoSvg, LOGO_ASPECT } from '../src/core/brand';

async function main() {
  const req = createRequire(path.join(process.cwd(), 'noop.js'));
  let pw: any; try { pw = req('playwright'); } catch { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
  const size = 1024, w = 640, h = w / LOGO_ASPECT; // mark width 62.5% of the icon; clear space well over one logo height
  const html = `<body style="margin:0"><div style="width:${size}px;height:${size}px;background:${BRAND.navy};display:flex;align-items:center;justify-content:center"><div style="width:${w}px;height:${h}px">${logoSvg('white').replace('<svg ', `<svg width="${w}" height="${h}" `)}</div></div></body>`;
  const b = await pw.chromium.launch(); const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(html);
  fs.mkdirSync('build', { recursive: true });
  await p.screenshot({ path: path.join('build', 'icon.png') });
  await b.close();
  console.log('wrote build/icon.png');
}
main().catch((e) => { console.error(e); process.exit(1); });
