// Bundles the Electron main/preload and the headless worker CLI with esbuild.
import { build } from 'esbuild';
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: true, external: ['electron'], logLevel: 'info' };
await build({ ...common, entryPoints: ['src/worker/cli.ts'], outfile: 'dist/worker.cjs' });
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs', sourcemap: false });
