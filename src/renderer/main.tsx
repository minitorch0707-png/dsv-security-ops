import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api, setZone } from './api';
import { Overview } from './pages/Overview';
import { Reports } from './pages/Reports';
import { Archive } from './pages/Archive';
import { RecordView } from './pages/Record';
import { Exceptions } from './pages/Exceptions';
import { Setup } from './pages/Setup';
import { BrandMark, ConnectScreen, FirstRun, type AuthInfo } from './pages/Connect';

type Who = { user: { upn: string; name: string; roles: string[]; source: string }; environment: 'demo' | 'dsv'; site: { id: string; name: string; zone: string } };

function useRoute() {
  const [r, setR] = useState(window.location.hash.slice(1) || '/overview');
  useEffect(() => {
    const h = () => setR(window.location.hash.slice(1) || '/overview');
    window.addEventListener('hashchange', h);
    const off = window.dsv?.onNavigate?.((route) => { window.location.hash = route; });
    return () => { window.removeEventListener('hashchange', h); off?.(); };
  }, []);
  return r;
}

const NAV = [
  ['/overview', 'Overview'],
  ['/reports', 'Weekly reports'],
  ['/archive', 'Shift archive'],
  ['/exceptions', 'Exceptions'],
  ['/setup', 'Setup & health'],
] as const;

function Gate() {
  const [info, setInfo] = useState<AuthInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reload = () => api<AuthInfo>('auth.status').then(setInfo).catch((e) => setErr(e.message));
  useEffect(() => { reload(); const off = window.dsv?.onAuthChanged?.(reload); const t = setInterval(reload, 60_000); return () => { off?.(); clearInterval(t); }; }, []);
  if (err) return <div className="loading" role="alert">{err}</div>;
  if (!info) return <div className="loading">Loading…</div>;
  if (info.firstRun) return <FirstRun />;
  if (info.environment === 'dsv' && !info.status.authorized) return <ConnectScreen info={info} reload={reload} />;
  return <App authKey={`${info.status.user?.upn ?? 'demo'}`} />;
}

function App({ authKey }: { authKey: string }) {
  const route = useRoute();
  const [who, setWho] = useState<Who | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { api<Who>('whoami').then((w) => { setWho(w); setZone(w.site.zone); }); }, [authKey]);
  const [, top, a, b] = route.split('/');
  const page = (() => {
    switch (top) {
      case 'overview': return <Overview />;
      case 'reports': return <Reports id={a ? decodeURIComponent(a) : undefined} />;
      case 'briefing': return <Reports summaryId={a ? decodeURIComponent(a) : undefined} />;
      case 'archive': return <Archive view={a} arg={b ? decodeURIComponent(b) : undefined} />;
      case 'slot': return <Archive view="slot" arg={a ? decodeURIComponent(a) : undefined} />;
      case 'report': return <RecordView id={decodeURIComponent(a ?? '')} />;
      case 'exceptions': return <Exceptions focus={a ? decodeURIComponent(a) : undefined} />;
      case 'exception': return <Exceptions focus={a ? decodeURIComponent(a) : undefined} />;
      case 'search': return <Archive view="search" arg={a ? decodeURIComponent(a) : ''} />;
      case 'setup': return <Setup />;
      default: return <Overview />;
    }
  })();
  const activeTop = top === 'report' || top === 'slot' || top === 'search' ? 'archive' : top === 'exception' ? 'exceptions' : top === 'briefing' ? 'reports' : top;
  return (
    <div className="shell">
      <aside className="side" aria-label="Main navigation">
        <div className="brand"><BrandMark width={104} /><div className="product">Security Operations</div><div className="pilot">Internal pilot</div></div>
        <nav>{NAV.map(([href, label]) => <a key={href} href={`#${href}`} className={activeTop === href.slice(1) ? 'active' : ''} aria-current={activeTop === href.slice(1) ? 'page' : undefined}>{label}</a>)}</nav>
        <div className="side-foot">
          {who && <>
            <div className={`envbadge env-${who.environment}`}>{who.environment === 'demo' ? 'DEMO — synthetic data' : 'DSV environment'}</div>
            <div className="who">{who.user.name}<br /><span>{who.user.roles.join(' · ')}</span></div>
            <div className="who"><span>{who.site.name}<br />Times: {who.site.zone}</span></div>
          </>}
        </div>
      </aside>
      <main className="main">
        <div className="topbar">
          <form role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) window.location.hash = `/search/${encodeURIComponent(q.trim())}`; }}>
            <label className="sr-only" htmlFor="gsearch">Search by report, exception or briefing ID</label>
            <input id="gsearch" placeholder="Find by ID, e.g. DSV-BRA-20261124-03" value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="submit">Find</button>
          </form>
          {who?.environment === 'demo' && <div className="demo-strip">Synthetic demo — not DSV records</div>}
        </div>
        {page}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Gate /></StrictMode>);
