import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, session, shell, Menu } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callApi, type HostServices, type User } from './api';
import { openRuntime, resetArchive, type Env, PRODUCT_NAME, type Runtime } from '../worker/runtime';
import { runCycle } from '../worker/jobs';
import { backgroundService } from './background';
import { checkBaseUrl, normalizeBaseUrl } from '../adapters/relay/feed';

const HEADLESS_FLAGS = ['--background', '--once', '--install-background', '--remove-background', '--background-status', '--confirm-shift-times'];
const BACKGROUND = process.argv.some((a) => HEADLESS_FLAGS.includes(a) || a.startsWith('--configure-relay'));
// Use the same database and encrypted feed key in the app and scheduler.
const appData = app.getPath('appData');
const namedProfile = path.join(appData, PRODUCT_NAME);
const legacyProfile = path.join(appData, 'dsv-security-ops');
const hasFeedKey = (dir: string) => fs.existsSync(path.join(dir, 'relay.key'));
const profile = hasFeedKey(namedProfile) || !hasFeedKey(legacyProfile) ? namedProfile : legacyProfile;
process.env.DSV_OPS_DATA_DIR ??= profile;
if (BACKGROUND) runBackground(); else bootDesktop();

/** Secure feed-key storage: encrypted with the OS (DPAPI / Keychain) and kept outside the database. */
function tokenStore() {
  // Linux is only used for automated tests: allow Electron's plain-text backend there when explicitly requested.
  if (process.platform === 'linux' && process.env.DSV_ALLOW_PLAINTEXT_KEYSTORE === '1') (safeStorage as any).setUsePlainTextEncryption?.(true);
  const file = () => path.join(process.env.DSV_OPS_DATA_DIR ?? app.getPath('userData'), 'relay.key');
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    get(): string | null {
      try { const b = fs.readFileSync(file()); return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : null; } catch { return null; }
    },
    set(t: string | null) {
      if (t === null) { fs.rmSync(file(), { force: true }); return; }
      if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure storage available, so the feed key was not saved.');
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.writeFileSync(file(), safeStorage.encryptString(t), { mode: 0o600 });
    },
  };
}

async function pdfFromHtml(html: string): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return await w.webContents.printToPDF({ pageSize: 'Letter', printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  } finally { w.destroy(); }
}

/**
 * Headless mode (no window): `--background --once` runs one sync + briefing cycle and exits (used by the OS scheduler).
 * Admin switches for IT / automation: `--configure-relay=<url>`, `--confirm-shift-times`, `--install-background`,
 * `--remove-background`, `--background-status`. Exit code 0 only if everything requested succeeded.
 * `DSV_ALLOW_TEST_CLOCK=1` + `DSV_TEST_NOW=<ISO>` lets automated tests simulate a later time (never set in production).
 */
function runBackground() {
  app.setName(PRODUCT_NAME);
  if (process.platform === 'darwin') app.dock?.hide();
  // Own Chromium session dir so a headless run never collides with the open window; the database (WAL) is shared safely.
  app.setPath('sessionData', fs.mkdtempSync(path.join(os.tmpdir(), 'dsv-bg-')));
  // The hidden PDF window closing must not quit the process mid-cycle (Windows quits when the last window is destroyed).
  app.on('window-all-closed', () => { /* stay alive until the cycle calls app.exit */ });
  const flag = (n: string) => process.argv.find((a) => a === n || a.startsWith(n + '='))?.split('=').slice(1).join('=');
  app.whenReady().then(async () => {
    let code = 0;
    try {

      const rt = openRuntime('dsv');
      fs.appendFileSync(path.join(rt.dir, 'headless-log.jsonl'), JSON.stringify({ start: new Date().toISOString(), args: process.argv.slice(1), testClock: process.env.DSV_ALLOW_TEST_CLOCK === '1' ? process.env.DSV_TEST_NOW ?? null : null }) + '\n');
      const ts = tokenStore();
      const fromStore = ts.get();
      if (fromStore && !process.env.DSV_RELAY_TOKEN) rt.relayToken = () => fromStore;
      rt.pdf = pdfFromHtml;
      rt.defaultOutputDir = path.join(app.getPath('documents'), 'DSV Weekly Briefings');
      rt.defaultFormsDir = path.join(app.getPath('documents'), rt.env === 'demo' ? 'DSV Shift Forms (demo)' : 'DSV Shift Forms');
      const bg = backgroundService(process.execPath);
      // Windows GUI-subsystem executables have no console, so every result is also appended to a log file in the data folder.
      const emit = (o: unknown) => { const line = JSON.stringify(o); console.log(line); fs.appendFileSync(path.join(rt.dir, 'headless-log.jsonl'), line + '\n'); };
      const url = flag('--configure-relay');
      if (url) { const a = structuredClone(rt.app); a.relay.baseUrl = checkBaseUrl(normalizeBaseUrl(url)); a.sync.source = 'relay'; rt.saveApp(a, 'cli'); emit({ configured: a.relay.baseUrl }); }
      if (process.argv.includes('--confirm-shift-times')) {
        const site = structuredClone(rt.site); const cur = site.roster[site.roster.length - 1];
        cur.exampleTimes = false; cur.version = cur.version.replace(/-EXAMPLE$/, '') + '-CONFIRMED'; rt.saveSite(site, 'cli'); emit({ shiftTimesConfirmed: true });
      }
      if (process.argv.includes('--install-background')) emit({ install: await bg.install() });
      if (process.argv.includes('--remove-background')) emit({ remove: await bg.remove() });
      if (process.argv.includes('--background-status')) emit({ status: await bg.status() });
      if (process.argv.includes('--once')) {
        const testNow = process.env.DSV_ALLOW_TEST_CLOCK === '1' && process.env.DSV_TEST_NOW ? process.env.DSV_TEST_NOW : null;
        const r = await runCycle(rt, { holder: `background:${process.pid}`, ...(testNow ? { now: () => testNow } : {}) });
        const count = (sql: string) => Number((rt.db.prepare(sql).get() as { c: number }).c);
        const briefDir = path.join(rt.dir, 'briefings');
        const summary = { atUtc: new Date().toISOString(), pid: process.pid, windowOpen: false, sync: r.sync, publications: r.publications, liveRebuilt: r.liveRebuilt, recovery: r.recovery,
          records: count('SELECT COUNT(*) c FROM intake_records'), publicationsStored: count('SELECT COUNT(*) c FROM publications'), savedFiles: fs.existsSync(briefDir) ? fs.readdirSync(briefDir) : [] };
        fs.writeFileSync(path.join(rt.dir, 'last-background-run.json'), JSON.stringify(summary, null, 2));
        emit({ background: true, ...summary });
        if (!r.sync.ok) code = 2;
      }
      rt.close();
    } catch (e) { console.error('background run failed:', (e as Error).message); try { fs.appendFileSync(path.join(process.env.DSV_OPS_DATA_DIR ?? '.', 'headless-log.jsonl'), JSON.stringify({ error: (e as Error).message }) + '\n'); } catch { /* ignore */ } code = 1; }
    app.exit(code);
  });
}

/** 'dsv' is the live workplace archive (starts empty). 'demo' exists only for developers/tests via --env=demo and is never reachable from the app UI. */
function activeEnv(): Env {
  const arg = process.argv.find((a) => a.startsWith('--env='))?.slice(6);
  return arg === 'demo' ? 'demo' : 'dsv';
}

function bootDesktop() {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  app.setName(PRODUCT_NAME);
  if (process.defaultApp) app.setAsDefaultProtocolClient('dsvops', process.execPath, [path.resolve(process.argv[1] ?? '.')]);
  else app.setAsDefaultProtocolClient('dsvops');

  let win: BrowserWindow | null = null;
  let rt: Runtime;
  let timer: NodeJS.Timeout | null = null;

  const routeFromDeepLink = (url: string) => {
    // dsvops://exception/DSV-BRA-EX-... → #/exception/DSV-BRA-EX-...
    const m = /^dsvops:\/\/(report|exception|slot|briefing)\/([A-Za-z0-9|%:._-]{1,120})$/.exec(url);
    return m ? `/${m[1]}/${m[2]}` : null;
  };
  app.on('second-instance', (_e, argv) => {
    const link = argv.find((a) => a.startsWith('dsvops://'));
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); const r = link && routeFromDeepLink(link); if (r) win.webContents.send('dsv:navigate', r); }
  });
  app.on('open-url', (e, url) => { e.preventDefault(); const r = routeFromDeepLink(url); if (r && win) win.webContents.send('dsv:navigate', r); });

  app.whenReady().then(async () => {
    const env = activeEnv();

    rt = openRuntime(env);

    // Strict CSP for everything the app loads; no remote content in the renderer.
    session.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'self' data: blob:; object-src 'none'; base-uri 'none'"] } }));
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    const ts = tokenStore();
    const stored = ts.get();
    rt.relayToken = () => process.env.DSV_RELAY_TOKEN || ts.get();
    rt.pdf = pdfFromHtml;
    rt.defaultOutputDir = path.join(app.getPath('documents'), 'DSV Weekly Briefings');
    rt.defaultFormsDir = path.join(app.getPath('documents'), rt.env === 'demo' ? 'DSV Shift Forms (demo)' : 'DSV Shift Forms');
    void stored;

    const localUser: User = env === 'demo'
      ? { upn: 'demo.manager@example.test', name: 'Demo manager (local operator)', roles: ['viewer', 'manager', 'admin'], source: 'demo_local_operator' }
      : { upn: `local:${os.userInfo().username}`, name: `${os.userInfo().username} (this computer)`, roles: ['viewer', 'manager', 'admin'], source: 'local_operator' };
    const currentUser = (): User => localUser;

    const host: HostServices = {
      async saveFile(name, content, filters) {
        const r = await dialog.showSaveDialog(win!, { defaultPath: name, filters });
        if (r.canceled || !r.filePath) return null;
        fs.writeFileSync(r.filePath, content, { mode: 0o600 });
        return r.filePath;
      },
      pdfFromHtml,
      async pickFile(filters) { const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters }); return r.canceled ? null : r.filePaths[0]; },
      async openExternal(url) { await shell.openExternal(url); },
      resetAndRelaunch(r) { resetArchive(r); app.relaunch(); app.exit(0); },
      setRelayToken: (t) => ts.set(t),
      hasRelayToken: () => !!ts.get(),
      canStoreSecrets: () => ts.available(),
      copyText: (t) => clipboard.writeText(t),
      async pickFolder() { const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; },
      async openPath(p) { await shell.openPath(p); },
      background: backgroundService(process.execPath),
    };

    ipcMain.handle('dsv:api', async (e, method, params) => {
      // Only our own top-level page may call the API.
      const url = e.senderFrame?.url ?? '';
      if (!url.startsWith('file://') || e.senderFrame !== e.sender.mainFrame) throw new Error('Rejected caller');
      try {
        return await callApi(rt, currentUser(), host, method, params);
      } catch (err) {
        throw new Error((err as Error).message.slice(0, 500));
      }
    });

    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' }, { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' },
    ]));

    win = new BrowserWindow({
      width: 1360, height: 900, minWidth: 1000, minHeight: 680, title: `${PRODUCT_NAME}${env === 'demo' ? ' — DEMO (synthetic)' : ''}`,
      backgroundColor: '#f4f6f9', show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    win.once('ready-to-show', () => win!.show());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });
    await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    const link = process.argv.find((a) => a.startsWith('dsvops://'));
    const r = link && routeFromDeepLink(link);
    if (r) win.webContents.send('dsv:navigate', r);

    // While the app is open it checks the form every minute, so a submitted form shows up in Issues and the
    // briefing within about a minute. (The background job, for when the window is closed, runs every 5 minutes.)
    const tick = async () => { await runCycle(rt, { holder: `desktop:${process.pid}`, everyMinutes: 1 }).catch((e) => console.error('cycle failed', e?.message)); };
    setTimeout(tick, 3000);
    timer = setInterval(tick, 60_000);
  });

  app.on('window-all-closed', async () => {
    if (timer) clearInterval(timer);
    rt?.close();
    app.quit();
  });
}
