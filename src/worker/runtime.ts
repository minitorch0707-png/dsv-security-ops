import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SITE_CONFIG, type SiteConfig } from '../core/config';
import { DEFAULT_AI_CONFIG, type AiConfig } from '../core/ai/ollama';
import { openDb, type DB } from '../store/db';
import { getJson, setJson, SqliteLeaseStore, type LeaseStore } from '../store/state';
import { DemoChannelSink, FlowWebhookSink, type NotificationSink } from '../adapters/notify/outbox';

export const PRODUCT_NAME = 'DSV Security Operations';
export const APP_VERSION = '0.1.0';

export type Env = 'demo' | 'dsv';

import { DEFAULT_EMAIL, type EmailConfig } from './email';

export type AppConfig = {
  environment: Env;
  ai: AiConfig;
  notifications: { channel: 'demo' | 'flow_webhook' | 'none'; flowWebhookUrl?: string; demoMode: 'ok' | 'fail' | 'timeout'; emailEnabled: false; weeklyPush: boolean };
  sync: { source: 'demo-local' | 'manual-import' | 'relay'; intervalMinutes: number };
  /** Owner-run hosted form (relay/). The feed key is NOT stored here: it lives in OS secure storage. */
  relay: { baseUrl: string; label?: string | null; pairedAtUtc?: string | null };
  /** Microsoft Forms export import. `formLabel` is the stable form id used for de-duplication across exports. */
  forms: { formLabel: string; exportTimeZone: string };
  intake: { formUrl: string; demoPort: number; lanPreview: boolean; postLabel: string };
  /** Final weekly briefings (HTML + PDF) are copied here automatically at the cutoff. Empty = <Documents>/DSV Weekly Briefings. */
  output: { folder: string; formsFolder?: string };
  linkBase: string;
  /** Briefing emails through the form service. Off by default; see worker/email.ts. */
  email?: EmailConfig;
  /** Morning handover time (site time, HH:MM). */
  handover?: { time: string };
  /** Name of the person using this computer, recorded on follow-up actions (e.g. "J. Smith, security supervisor"). */
  operatorName?: string;
};

export function defaultAppConfig(env: Env): AppConfig {
  return {
    environment: env,
    // Local Ollama is ON by default (pilot and production). It only rephrases highlights; any problem falls back to the labelled template.
    ai: { ...DEFAULT_AI_CONFIG, enabled: true },
    notifications: env === 'demo' ? { channel: 'demo', demoMode: 'ok', emailEnabled: false, weeklyPush: false } : { channel: 'none', demoMode: 'ok', emailEnabled: false, weeklyPush: false },
    sync: env === 'demo' ? { source: 'demo-local', intervalMinutes: 15 } : { source: 'relay', intervalMinutes: 5 },
    relay: { baseUrl: '' },
    forms: { formLabel: 'security-checklist-form', exportTimeZone: 'America/Toronto' },
    intake: { formUrl: env === 'demo' ? 'http://127.0.0.1:4780/f' : '', demoPort: 4780, lanPreview: false, postLabel: 'Guard station — main gatehouse' },
    output: { folder: '' },
    email: { ...DEFAULT_EMAIL },
    handover: { time: '06:00' },
    linkBase: 'dsvops://',
  };
}

/** Per-environment data directory. Demo and live data never share a database ('dsv' is the live workplace archive). */
export function dataDir(env: Env): string {
  const override = process.env.DSV_OPS_DATA_DIR;
  const base = override
    ? override
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', PRODUCT_NAME)
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), PRODUCT_NAME)
        : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), PRODUCT_NAME);
  return path.join(base, 'environments', env);
}

export type Runtime = {
  env: Env;
  dir: string;
  db: DB;
  site: SiteConfig;
  app: AppConfig;
  leases: LeaseStore;
  sink: NotificationSink | null;
  /** Feed key for the hosted form. Electron main replaces this with an OS-encrypted store; tests/CI may use DSV_RELAY_TOKEN. */
  relayToken: () => string | null;
  /** Renders HTML to PDF (Electron only). When set, final weekly briefings are also saved as PDF files. */
  pdf?: (html: string) => Promise<Buffer>;
  /** Default folder for final weekly files when app.output.folder is empty (Electron sets <Documents>/DSV Weekly Briefings). */
  defaultOutputDir?: string;
  /** Default audit folder for every submitted form (Electron sets <Documents>/DSV Shift Forms). */
  defaultFormsDir?: string;
  saveSite(cfg: SiteConfig, actor: string): void;
  saveApp(cfg: AppConfig, actor: string): void;
  close(): void;
};

export function openRuntime(env: Env, opts: { dbFile?: string } = {}): Runtime {
  const dir = dataDir(env);
  const db = openDb(opts.dbFile ?? path.join(dir, 'ops.sqlite'));
  let site = getJson<SiteConfig>(db, 'settings', 'site_config', DEFAULT_SITE_CONFIG);
  let app = { ...defaultAppConfig(env), ...getJson<Partial<AppConfig>>(db, 'settings', 'app_config', {}), environment: env } as AppConfig;
  app.output ??= { folder: '' };
  const rt: Runtime = {
    env, dir, db, site, app,
    leases: new SqliteLeaseStore(db),
    sink: null,
    relayToken: () => process.env.DSV_RELAY_TOKEN || null,
    saveSite(cfg, actor) { setJson(db, 'settings', 'site_config', cfg); rt.site = site = cfg; db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), actor, 'site_config_saved', 'settings', 'site_config', JSON.stringify({ configVersion: cfg.configVersion })); },
    saveApp(cfg, actor) { setJson(db, 'settings', 'app_config', cfg); rt.app = app = cfg; rt.sink = buildSink(rt); db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), actor, 'app_config_saved', 'settings', 'app_config', JSON.stringify({ channel: cfg.notifications.channel, ai: cfg.ai.enabled, sync: cfg.sync.source })); },
    close() { db.close(); },
  };
  rt.sink = buildSink(rt);
  return rt;
}

function buildSink(rt: Runtime): NotificationSink | null {
  const n = rt.app.notifications;
  if (n.channel === 'demo') return new DemoChannelSink(path.join(rt.dir, 'demo-channel.jsonl'), () => rt.app.notifications.demoMode, rt.app.linkBase + 'exception/');
  if (n.channel === 'flow_webhook' && n.flowWebhookUrl) return new FlowWebhookSink(n.flowWebhookUrl, rt.app.linkBase + 'exception/');
  return null;
}

/**
 * Wipes every imported record, briefing and audit entry (and the archived export files) but keeps the
 * settings (form link, shift times, AI options). Used to clear TEST submissions before real use.
 * The caller must relaunch the app afterwards.
 */
export function resetArchive(rt: Runtime): void {
  const site = rt.site, app = rt.app, file = path.join(rt.dir, 'ops.sqlite');
  rt.close();
  for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
  fs.rmSync(path.join(rt.dir, 'imports'), { recursive: true, force: true });
  const db = openDb(file);
  setJson(db, 'settings', 'site_config', site);
  setJson(db, 'settings', 'app_config', app);
  db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), 'local', 'archive_reset', 'archive', 'all', '{}');
  db.close();
}
