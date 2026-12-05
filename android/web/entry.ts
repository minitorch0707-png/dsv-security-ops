import { Buffer } from 'buffer';
import { native, sync, asyncOp } from './platform';

const browserFetch = globalThis.fetch.bind(globalThis);
(globalThis as any).Buffer = Buffer;
(globalThis as any).process = {
  platform: 'android', pid: native.pid(), env: { DSV_OPS_DATA_DIR: native.root() }, cwd: () => native.root(),
};
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof Request ? input.url : input.href, location.href);
  if (url.origin === location.origin) return browserFetch(input, init);
  init.signal?.throwIfAborted();
  const result = await asyncOp<{ status: number; text: string }>('fetch', url.href, init.method ?? 'GET', Object.fromEntries(new Headers(init.headers)), init.body ?? null);
  init.signal?.throwIfAborted();
  return new Response(result.status === 204 ? null : result.text, { status: result.status });
};
const { openRuntime, resetArchive } = await import('../../src/worker/runtime');
const { runCycle } = await import('../../src/worker/jobs');
const { callApi } = await import('../../src/main/api');
const rt = openRuntime('dsv');
rt.relayToken = () => sync<string | null>('getToken');
rt.defaultOutputDir = native.root() + '/Briefings';
rt.defaultFormsDir = native.root() + '/Shift Forms';
rt.pdf = async (html) => Buffer.from(await asyncOp<string>('pdf', html), 'base64');
const user = { upn: 'android:local', name: 'This Android device', roles: ['viewer', 'manager', 'admin'] as const, source: 'local_operator' as const };
const host = {
  saveFile: (name: string, data: string | Buffer) => asyncOp<string | null>('saveFile', name, Buffer.from(data).toString('base64')),
  pickFile: (filters: { extensions: string[] }[]) => asyncOp<string | null>('pickFile', filters.flatMap((f) => f.extensions)),
  pdfFromHtml: rt.pdf,
  openExternal: (url: string) => asyncOp<void>('openExternal', url),
  resetAndRelaunch: () => { resetArchive(rt); location.reload(); },
  setRelayToken: (token: string | null) => sync('setToken', token),
  hasRelayToken: () => !!rt.relayToken(),
  canStoreSecrets: () => sync<boolean>('canStoreSecrets'),
  copyText: (value: string) => asyncOp<void>('copyText', value),
  openPath: (path: string) => asyncOp<void>('openPath', path),
  background: {
    status: async () => sync('scheduleStatus'),
    install: async () => sync('scheduleEnable', true),
    remove: async () => sync('scheduleEnable', false),
  },
};
const background = new URLSearchParams(location.search).has('background');
if (background) {
  let ok = false;
  try { ok = !rt.app.relay.baseUrl || (await runCycle(rt)).sync.ok; }
  finally { rt.close(); sync('finished', ok); }
} else {
  (globalThis as any).dsv = { call: (method: string, params: unknown) => callApi(rt, { ...user, roles: [...user.roles] }, host, method, params) };
  const runForeground = () => { if (document.visibilityState === 'visible') void runCycle(rt).catch(console.error); };
  document.addEventListener('visibilitychange', runForeground);
  setInterval(runForeground, 60_000);
  runForeground();
  document.dispatchEvent(new Event('dsv-ready'));
}
