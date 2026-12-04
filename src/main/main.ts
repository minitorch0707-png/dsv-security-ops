import { app, BrowserWindow, dialog, ipcMain, session, shell, Menu } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callApi, type HostServices, type User } from './api';
import { openRuntime, resetArchive, type Env, PRODUCT_NAME, type Runtime } from '../worker/runtime';
import { runCycle } from '../worker/jobs';
import { startDemoIntake, type DemoIntake } from '../adapters/demo-intake/server';

bootDesktop();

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
  let intake: DemoIntake | null = null;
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
    process.env.DSV_OPS_DATA_DIR ??= app.getPath('userData');
    rt = openRuntime(env);

    // Strict CSP for everything the app loads; no remote content in the renderer.
    session.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'self' data: blob:; object-src 'none'; base-uri 'none'"] } }));
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    if (env === 'demo') {
      try { intake = await startDemoIntake(rt, { lan: rt.app.intake.lanPreview }); } catch (e) { console.error('Demo intake could not start:', (e as Error).message); }
    }

    const localUser: User = env === 'demo'
      ? { upn: 'demo.manager@example.test', name: 'Demo manager (local operator)', roles: ['viewer', 'manager', 'admin'], source: 'demo_local_operator' }
      : { upn: `local:${os.userInfo().username}`, name: `${os.userInfo().username} (this Mac)`, roles: ['viewer', 'manager', 'admin'], source: 'local_operator' };
    const currentUser = (): User => localUser;

    const host: HostServices = {
      async saveFile(name, content, filters) {
        const r = await dialog.showSaveDialog(win!, { defaultPath: name, filters });
        if (r.canceled || !r.filePath) return null;
        fs.writeFileSync(r.filePath, content, { mode: 0o600 });
        return r.filePath;
      },
      async pdfFromHtml(html) {
        const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
        try {
          await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
          return await w.webContents.printToPDF({ pageSize: 'Letter', printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
        } finally { w.destroy(); }
      },
      async pickFile(filters) { const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters }); return r.canceled ? null : r.filePaths[0]; },
      async openExternal(url) { await shell.openExternal(url); },
      resetAndRelaunch(r) { resetArchive(r); app.relaunch(); app.exit(0); },
      demoIntakeUrl: () => intake?.url ?? null,
    };

    ipcMain.handle('dsv:api', async (e, method, params) => {
      // Only our own top-level page may call the API.
      const url = e.senderFrame?.url ?? '';
      if (!url.startsWith('file://') || e.senderFrame !== e.sender.mainFrame) throw new Error('Rejected caller');
      try {
        const r = await callApi(rt, currentUser(), host, method, params);
        if (method === 'overview' && r && typeof r === 'object') (r as any).demoIntakeUrl = intake?.url ?? null;
        return r;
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

    // While the app is open it keeps coverage/exception state fresh. Nothing is fetched from the network.
    const tick = async () => { await runCycle(rt, { holder: `desktop:${process.pid}` }).catch((e) => console.error('cycle failed', e?.message)); };
    setTimeout(tick, 3000);
    timer = setInterval(tick, rt.app.sync.intervalMinutes * 60_000);
  });

  app.on('window-all-closed', async () => {
    if (timer) clearInterval(timer);
    await intake?.close();
    rt?.close();
    app.quit();
  });
}
