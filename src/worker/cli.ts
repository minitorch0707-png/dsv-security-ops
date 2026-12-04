/**
 * Headless worker / operator CLI. Shares the reporting core with the desktop app.
 *
 *   dsv-ops [--env demo|dsv] <command> [options]
 *
 * In production the packaged app runs this with `--worker`, e.g. from Windows Task Scheduler:
 *   "DSV Security Operations.exe" --worker --env dsv cycle
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DateTime } from 'luxon';
import { openRuntime, dataDir, type Env } from './runtime';
import { health, runCycle, runSync } from './jobs';
import { seedDemo } from './seed';
import { publishPeriod } from '../store/publish';
import { periodFor } from '../core/roster';
import { readImportFile } from '../adapters/import/import';
import { ingest } from '../store/pipeline';
import { auditScopeCsv, exceptionsCsv } from '../store/exports';
import { aiHealth } from '../core/ai/ollama';
import { validateProfile, profileSummary } from '../adapters/graph/profile';
import { applyProfile } from '../main/authApi';
import { workerTokenProvider } from '../adapters/graph/graph';
import { windowsStoreSigner } from '../adapters/graph/worker-cred';
import { reconcileNotification } from '../adapters/notify/outbox';
import { windowsTaskXml, launchdPlist } from './schedule';
import { addDays, slotsForServiceRange, validateContinuity } from '../core/roster';

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const HELP = `DSV Security Operations — worker CLI
  --env demo|dsv            environment (default demo); data never crosses environments
  seed-demo [--reset]       load synthetic fixtures (demo only)
  cycle                     sync → coverage → reminders → alerts → scheduled publications → heartbeat
  sync                      pull intake from the configured source
  publish --cadence weekly|daily --period YYYY-MM-DD [--allow-stale "reason" --approved-by NAME]
  preview --cadence weekly|daily --period YYYY-MM-DD --out file.html
  import FILE.csv|FILE.json ingest an approved export (dry runs while Graph is pending)
  export-audit --from YYYY-MM-DD --to YYYY-MM-DD --out file.csv
  export-exceptions --out file.csv
  health                    JSON health (sync, heartbeat, outbox, AI)
  roster-check [--from D --to D]  validate roster continuity (gaps/overlaps)
  reconcile-notification ID mark_delivered|retry --actor NAME --note TEXT
  import-profile FILE.json  [--dry-run]  validate and install the DSV deployment profile (non-secret) for THIS account
  configure-worker --thumbprint SHA1 [--store LocalMachine|CurrentUser]  set the worker certificate (Windows store) for THIS account
  preflight                 IT check: profile, certificate, token, SharePoint read/write, heartbeat, Ollama (exit 0 = all passed)
  schedule --print windows|mac [--exe PATH]  print Task Scheduler XML / launchd plist
  where                     print the data directory`;

export async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a) => a !== '--worker');
  const IT_COMMANDS = ['import-profile', 'configure-worker', 'preflight'];
  const first = args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--env'].includes(args[i - 1])));
  const env = (arg(args, 'env') ?? (first && IT_COMMANDS.includes(first) ? 'dsv' : 'demo')) as Env; // IT commands default to the DSV environment
  if (!['demo', 'dsv'].includes(env)) { console.error('Unknown --env'); return 2; }
  const VALUED = new Set(['--env', '--cadence', '--period', '--out', '--from', '--to', '--allow-stale', '--approved-by', '--actor', '--note', '--print', '--exe', '--thumbprint', '--store']);
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.has(args[i - 1])));
  const cmd = positional[0];
  if (!cmd || cmd === 'help') { console.log(HELP); return 0; }
  if (cmd === 'where') { console.log(dataDir(env)); return 0; }
  if (cmd === 'seed-demo' && args.includes('--reset')) {
    const f = path.join(dataDir('demo'), 'ops.sqlite');
    for (const x of [f, f + '-wal', f + '-shm', path.join(dataDir('demo'), 'demo-channel.jsonl')]) fs.rmSync(x, { force: true });
  }
  const rt = openRuntime(env);
  try {
    switch (cmd) {
      case 'seed-demo': {
        const r = seedDemo(rt);
        const c = await runCycle(rt, { trigger: 'manual' });
        console.log(JSON.stringify({ seeded: r.ingested, publications: c.publications, alerts: c.dispatch }, null, 2));
        return 0;
      }
      case 'cycle': {
        const r = await runCycle(rt);
        console.log(JSON.stringify(r, null, 2));
        return r.sync.ok ? 0 : 3;
      }
      case 'sync': { const r = await runSync(rt); console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 3; }
      case 'publish':
      case 'preview': {
        const cadence = (arg(args, 'cadence') ?? 'weekly') as 'weekly' | 'daily';
        const anchor = arg(args, 'period') ?? DateTime.now().setZone(rt.site.timeZone).toISODate()!;
        const p = periodFor(rt.site, cadence, anchor);
        const allow = arg(args, 'allow-stale');
        const r = await publishPeriod(rt.db, rt.site, {
          cadence, periodStart: p.start, environment: env, trigger: cmd === 'preview' ? 'preview' : 'manual', actor: `cli:${process.env.USER ?? process.env.USERNAME ?? 'operator'}`,
          ai: rt.app.ai, leases: rt.leases, holder: `cli:${process.pid}`, allowStale: allow ? { reason: allow, approvedBy: arg(args, 'approved-by') ?? 'unknown' } : undefined,
        });
        const out = arg(args, 'out');
        if (out && 'html' in r) fs.writeFileSync(out, r.html);
        const { html: _h, ...rest } = r as any;
        console.log(JSON.stringify(rest, null, 2));
        return ['published', 'unchanged', 'preview'].includes(r.status) ? 0 : 4;
      }
      case 'import': {
        const file = positional[1];
        const r = readImportFile(file, env);
        let ingested = 0, dup = 0;
        for (const e of r.envelopes) ingest(rt.db, rt.site, e).duplicateDelivery ? dup++ : ingested++;
        console.log(JSON.stringify({ ingested, duplicates: dup, errors: r.errors, sha256: r.sha256 }, null, 2));
        return r.errors.length ? 5 : 0;
      }
      case 'export-audit': {
        const from = arg(args, 'from')!, to = arg(args, 'to') ?? from;
        fs.writeFileSync(arg(args, 'out') ?? `audit-${from}.csv`, auditScopeCsv(rt.db, rt.site, from, to, new Date().toISOString(), env));
        return 0;
      }
      case 'export-exceptions': fs.writeFileSync(arg(args, 'out') ?? 'exceptions.csv', exceptionsCsv(rt.db, rt.site)); return 0;
      case 'health': console.log(JSON.stringify({ ...health(rt), ai: await aiHealth(rt.app.ai) }, null, 2)); return 0;
      case 'roster-check': {
        const from = arg(args, 'from') ?? DateTime.now().toISODate()!;
        const to = arg(args, 'to') ?? addDays(from, 27);
        const issues = validateContinuity(slotsForServiceRange(rt.site, from, to));
        console.log(JSON.stringify({ from, to, issues }, null, 2));
        return issues.length ? 6 : 0;
      }
      case 'reconcile-notification': {
        reconcileNotification(rt.db, positional[1], positional[2] as 'mark_delivered' | 'retry', arg(args, 'actor') ?? 'operator', arg(args, 'note') ?? '');
        return 0;
      }
      case 'import-profile': {
        const f = positional[1];
        if (!f) { console.error('Usage: import-profile FILE.json [--dry-run]'); return 2; }
        const v = validateProfile(fs.readFileSync(f, 'utf8'));
        if (!v.ok) { console.error('Profile rejected:\n - ' + v.errors.join('\n - ')); return 2; }
        if (args.includes('--dry-run')) { console.log(JSON.stringify({ valid: true, warnings: v.warnings, profile: profileSummary(v.profile) }, null, 2)); return 0; }
        applyProfile(rt, v.profile, 'cli:import-profile');
        console.log(JSON.stringify({ imported: true, warnings: v.warnings, profile: profileSummary(v.profile), dataDir: rt.dir }, null, 2));
        return 0;
      }
      case 'configure-worker': {
        const g = rt.app.sync.graph;
        if (!g) { console.error('Import the deployment profile first (import-profile).'); return 2; }
        const tp = arg(args, 'thumbprint'); const store = (arg(args, 'store') ?? 'LocalMachine') as 'LocalMachine' | 'CurrentUser';
        if (!tp) { console.error('Usage: configure-worker --thumbprint <SHA-1 thumbprint> [--store LocalMachine|CurrentUser]'); return 2; }
        windowsStoreSigner(tp, store, async () => ({ stdout: '', stderr: '' })); // validates format only
        const a = structuredClone(rt.app);
        a.sync.graph = { ...g, workerCertThumbprint: tp.replace(/[\s:]/g, '').toUpperCase(), workerCertStore: store, workerCertPrivateKeyPath: undefined };
        rt.saveApp(a, 'cli:configure-worker');
        console.log(JSON.stringify({ configured: true, thumbprint: a.sync.graph.workerCertThumbprint, store, dataDir: rt.dir }, null, 2));
        return 0;
      }
      case 'preflight': return preflight(rt);
      case 'schedule': {
        const kind = arg(args, 'print');
        const exe = arg(args, 'exe') ?? (kind === 'windows' ? 'C:\\Program Files\\DSV Security Operations\\DSV Security Operations.exe' : '/Applications/DSV Security Operations.app/Contents/MacOS/DSV Security Operations');
        console.log(kind === 'mac' ? launchdPlist(exe, env, rt.app.sync.intervalMinutes) : windowsTaskXml(exe, env, rt.app.sync.intervalMinutes));
        return 0;
      }
      default: console.error(`Unknown command ${cmd}\n${HELP}`); return 2;
    }
  } finally {
    rt.close();
  }
}

type Step = { step: string; ok: boolean; detail: string };
/** IT preflight for the worker identity. Every step is independent evidence for docs/LIVE_VERIFICATION_LOG.md. */
async function preflight(rt: ReturnType<typeof openRuntime>): Promise<number> {
  const steps: Step[] = [];
  const add = (step: string, ok: boolean, detail: string) => { steps.push({ step, ok, detail }); return ok; };
  const g = rt.app.sync.graph;
  add('Deployment profile installed for this account', !!g, g ? `tenant ${g.tenantId}, site list ${g.intakeListId}` : 'Run import-profile first');
  if (g) {
    add('Worker app + certificate configured', !!(g.workerClientId && g.workerCertThumbprint), g.workerCertThumbprint ? `thumbprint ${g.workerCertThumbprint.slice(0, 8)}…, store ${g.workerCertStore ?? 'LocalMachine'}${g.workerCertPrivateKeyPath ? ' (PEM path mode)' : ''}` : 'Run configure-worker --thumbprint …');
    let token: (() => Promise<string>) | null = null;
    try { token = await workerTokenProvider(g); await token(); add('Worker obtains a Microsoft Graph token (certificate sign-in)', true, 'token acquired (not displayed)'); }
    catch (e) { add('Worker obtains a Microsoft Graph token (certificate sign-in)', false, (e as Error).message.slice(0, 300)); token = null; }
    if (token) {
      const get = async (u: string, init: any = {}) => fetch('https://graph.microsoft.com/v1.0' + u, { ...init, headers: { authorization: `Bearer ${await token!()}`, 'content-type': 'application/json' } });
      const chk = async (name: string, fn: () => Promise<Response>) => { try { const r = await fn(); add(name, r.ok, r.ok ? `HTTP ${r.status}` : `HTTP ${r.status} — ${(await r.text()).slice(0, 160)}`); } catch (e) { add(name, false, (e as Error).message); } };
      await chk('Read the Intake list', () => get(`/sites/${g.siteId}/lists/${g.intakeListId}/items?$top=1`));
      if (g.workerStatusListId) await chk('Write the worker heartbeat item', () => get(`/sites/${g.siteId}/lists/${g.workerStatusListId}/items/1/fields`, { method: 'PATCH', body: JSON.stringify({ HeartbeatUtc: new Date().toISOString(), Host: os.hostname(), LastRunOk: 'true' }) }));
      else add('Write the worker heartbeat item', false, 'workerStatusListId is missing from the profile');
      if (g.briefingsLibraryDriveId) await chk('Reach the briefings library', () => get(`/drives/${g.briefingsLibraryDriveId}/root`));
      else add('Reach the briefings library', false, 'briefingsLibraryDriveId is missing from the profile');
    }
  }
  const h = await aiHealth(rt.app.ai);
  add('Local Ollama (optional; reports publish without it)', h.ok, h.detail);
  const required = steps.filter((x) => !x.step.startsWith('Local Ollama'));
  console.log(JSON.stringify({ host: os.hostname(), at: new Date().toISOString(), allRequiredPassed: required.every((x) => x.ok), steps }, null, 2));
  return required.every((x) => x.ok) ? 0 : 5;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
