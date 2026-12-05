import { build } from 'esbuild';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const android = fileURLToPath(new URL('../', import.meta.url));
const root = path.dirname(android);
const resolve = createRequire(path.join(android, 'package.json')).resolve;
const assets = path.join(android, 'app/src/main/assets/web');
const shim = path.join(android, 'web/platform.ts');
await build({
  absWorkingDir: root,
  entryPoints: ['android/web/launch.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['chrome105'],
  outfile: path.join(assets, 'app.js'),
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'android-node-adapters',
    setup(b) {
      b.onResolve({ filter: /^node:(module|fs|os|path|crypto|zlib)$/ }, ({ path: id }) => {
        const kind = id.slice(5);
        if (kind === 'path') return { path: resolve('path-browserify') };
        return { path: kind, namespace: 'dsv-android' };
      });
      b.onLoad({ filter: /.*/, namespace: 'dsv-android' }, ({ path: kind }) => ({
        contents: kind === 'crypto' ? `export { createHash, randomUUID, randomBytes } from ${JSON.stringify(shim)}`
          : kind === 'module' ? `export { createRequire } from ${JSON.stringify(shim)}`
          : kind === 'zlib' ? `import { inflateSync } from ${JSON.stringify(resolve('fflate'))}; export default { inflateRawSync: (data) => globalThis.Buffer.from(inflateSync(data)) }`
          : `export { ${kind} as default } from ${JSON.stringify(shim)}`,
        resolveDir: android,
      }));
      b.onResolve({ filter: /^(buffer|path-browserify|fflate)$/ }, ({ path: id }) => ({ path: resolve(id === 'buffer' ? 'buffer/' : id) }));
    },
  }],
});
const icons = path.join(android, 'app/src/main/res/drawable-nodpi');
await fs.mkdir(icons, { recursive: true });
await fs.copyFile(path.join(root, 'build/icon.png'), path.join(icons, 'dsv_launcher.png'));
await fs.writeFile(path.join(assets, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self' data: blob:; base-uri 'none'">
<title>DSV Security Operations</title><link rel="stylesheet" href="./app.css"></head>
<body><div id="root"><p>Opening DSV Security Operations…</p></div><script type="module" src="./app.js"></script></body></html>`);
