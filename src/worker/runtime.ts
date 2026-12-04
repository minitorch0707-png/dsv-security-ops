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

export type GraphConfig = {
  tenantId: string; // pinned tenant (GUID) — never "common" in production
  clientId: string; // public client for the desktop (PKCE)
  workerClientId?: string; // certificate-backed app for the unattended worker
  /** Windows: SHA-1 thumbprint of the cert in the certificate store (non-exportable key). macOS PEM mode: SHA-256 thumbprint. */
  workerCertThumbprint?: string;
  workerCertStore?: 'LocalMachine' | 'CurrentUser';
  workerCertPrivateKeyPath?: string; // path in OS-protected storage; never in the repo
  siteId: string; // SharePoint site id (selected resource grant)
  intakeListId: string;
  reportsListId?: string;
  briefingsLibraryDriveId?: string;
  workerStatusListId?: string;
  sharePointWebUrl?: string; // for restricted source links
};

export type AppConfig = {
  environment: Env;
  ai: AiConfig;
  notifications: { channel: 'demo' | 'flow_webhook' | 'none'; flowWebhookUrl?: string; demoMode: 'ok' | 'fail' | 'timeout'; emailEnabled: false; weeklyPush: boolean };
  sync: { source: 'demo-local' | 'import-folder' | 'graph'; importFolder?: string; graph?: GraphConfig; intervalMinutes: number };
  intake: { formUrl: string; demoPort: number; lanPreview: boolean; postLabel: string };
  linkBase: string;
};

export function defaultAppConfig(env: Env): AppConfig {
  return {
    environment: env,
    // Local Ollama is ON by default (pilot and production). It only rephrases highlights; any problem falls back to the labelled template.
    ai: { ...DEFAULT_AI_CONFIG, enabled: true },
    notifications: env === 'demo' ? { channel: 'demo', demoMode: 'ok', emailEnabled: false, weeklyPush: false } : { channel: 'none', demoMode: 'ok', emailEnabled: false, weeklyPush: false },
    sync: env === 'demo' ? { source: 'demo-local', intervalMinutes: 15 } : { source: 'import-folder', intervalMinutes: 15 },
    intake: { formUrl: env === 'demo' ? 'http://127.0.0.1:4780/f' : '', demoPort: 4780, lanPreview: false, postLabel: 'Guard station — main gatehouse (example label)' },
    linkBase: 'dsvops://',
  };
}

/** Per-environment data directory. Demo and DSV data never share a database. */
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
  /** Desktop only: delegated Graph token of the signed-in manager. The worker uses its certificate instead. */
  graphToken?: () => Promise<string>;
  saveSite(cfg: SiteConfig, actor: string): void;
  saveApp(cfg: AppConfig, actor: string): void;
  close(): void;
};

export function openRuntime(env: Env, opts: { dbFile?: string } = {}): Runtime {
  const dir = dataDir(env);
  const db = openDb(opts.dbFile ?? path.join(dir, 'ops.sqlite'));
  let site = getJson<SiteConfig>(db, 'settings', 'site_config', DEFAULT_SITE_CONFIG);
  let app = { ...defaultAppConfig(env), ...getJson<Partial<AppConfig>>(db, 'settings', 'app_config', {}), environment: env } as AppConfig;
  const rt: Runtime = {
    env, dir, db, site, app,
    leases: new SqliteLeaseStore(db),
    sink: null,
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
