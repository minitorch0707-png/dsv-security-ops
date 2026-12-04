declare global {
  interface Window { dsv: { call<T = any>(method: string, params?: unknown): Promise<T>; onNavigate(fn: (route: string) => void): () => void; onAuthChanged(fn: () => void): () => void } }
}
export const api = <T = any>(method: string, params?: unknown): Promise<T> => window.dsv.call<T>(method, params).catch((e: Error) => { throw new Error(e.message.replace(/^Error invoking remote method 'dsv:api': (Error: )?/, '')); });

const ZONE = 'America/Toronto';
let zone = ZONE;
export const setZone = (z: string) => { zone = z; };
export function fmt(utc: string | null | undefined, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) {
  if (!utc) return '—';
  const d = new Date(utc);
  if (isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: zone, timeZoneName: opts.hour ? 'short' : undefined }).format(d);
}
export function fmtDay(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}
export const localWall = (s: string) => s.replace('T', ' ');
export function navigate(route: string) { window.location.hash = route.startsWith('#') ? route : `#${route}`; }
