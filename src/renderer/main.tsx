import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api, setZone } from './api';
import { Briefing } from './pages/Briefing';
import { Ask } from './pages/Ask';
import { Ref } from './pages/Ref';
import { Reports } from './pages/Reports';
import { Archive } from './pages/Archive';
import { RecordView } from './pages/Record';
import { Exceptions } from './pages/Exceptions';
import { Setup } from './pages/Setup';
import { BrandMark } from './components/ui';

type Who = { user: { upn: string; name: string; roles: string[]; source: string }; environment: 'demo' | 'dsv'; site: { id: string; name: string; zone: string }; archive: { kind: string; label: string; detail: string } };

function useRoute() {
  const [r, setR] = useState(window.location.hash.slice(1) || '/briefing');
  useEffect(() => {
    const h = () => setR(window.location.hash.slice(1) || '/briefing');
    window.addEventListener('hashchange', h);
    const off = window.dsv?.onNavigate?.((route) => { window.location.hash = route; });
    return () => { window.removeEventListener('hashchange', h); off?.(); };
  }, []);
  return r;
}

const NAV = [
  ['/briefing', 'Briefing'],
  ['/issues', 'Issues needing attention'],
  ['/ask', 'Ask'],
  ['/archive', 'Shift records'],
  ['/setup', 'Setup'],
] as const;

function App() {
  const route = useRoute();
  const [who, setWho] = useState<Who | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { const load = () => api<Who>('whoami').then((w) => { setWho(w); setZone(w.site.zone); }).catch(() => {}); load(); const t = setInterval(load, 20_000); window.addEventListener('hashchange', load); return () => { clearInterval(t); window.removeEventListener('hashchange', load); }; }, []);
  const [, top, a, b] = route.split('/');
  const page = (() => {
    switch (top) {
      case 'overview':
      case 'briefing': return <Briefing tab={a} />;
      case 'ask': return <Ask />;
      case 'summary': return <Reports summaryId={a ? decodeURIComponent(a) : undefined} />;
      case 'ref': return <Ref id={decodeURIComponent(a ?? '')} />;
      case 'issues': return <Exceptions focus={a ? decodeURIComponent(a) : undefined} />;
      case 'reports': return <Reports id={a ? decodeURIComponent(a) : undefined} />;
      case 'archive': return <Archive view={a} arg={b ? decodeURIComponent(b) : undefined} />;
      case 'slot': return <Archive view="slot" arg={a ? decodeURIComponent(a) : undefined} />;
      case 'report': return <RecordView id={decodeURIComponent(a ?? '')} />;
      case 'exceptions': return <Exceptions focus={a ? decodeURIComponent(a) : undefined} />;
      case 'exception': return <Exceptions focus={a ? decodeURIComponent(a) : undefined} />;
      case 'search': return <Archive view="search" arg={a ? decodeURIComponent(a) : ''} />;
      case 'setup': return <Setup />;
      default: return <Briefing />;
    }
  })();
  const activeTop = top === 'report' || top === 'slot' || top === 'search' || top === 'ref' ? 'archive' : top === 'exception' || top === 'exceptions' ? 'issues' : top === 'overview' || top === 'reports' || top === 'summary' ? 'briefing' : top;
  return (
    <div className="shell">
      <aside className="side" aria-label="Main navigation">
        <div className="brand"><BrandMark width={104} /><div className="product">Security Operations</div><div className="pilot">Standalone · this computer</div></div>
        <nav>{NAV.map(([href, label]) => <a key={href} href={`#${href}`} className={activeTop === href.slice(1) ? 'active' : ''} aria-current={activeTop === href.slice(1) ? 'page' : undefined}>{label}</a>)}</nav>
        <div className="side-foot">
          {who && <>
            <div className={`envbadge arch-${who.archive.kind}`} title={who.archive.detail}>{who.archive.label}</div>
            <div className="who">{who.user.name}<br /><span>{who.user.roles.join(' · ')}</span></div>
            <div className="who"><span>{who.site.name}<br />Times: {who.site.zone}</span></div>
          </>}
        </div>
      </aside>
      <main className="main">
        <div className="topbar">
          <form role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) window.location.hash = `/search/${encodeURIComponent(q.trim())}`; }}>
            <label className="sr-only" htmlFor="gsearch">Search by report, exception or briefing ID</label>
            <input id="gsearch" placeholder="Find a record by ID, e.g. DSV-BRA-20261124-03" value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="submit">Find</button>
          </form>
          {who && who.archive.kind !== 'live' && <div className={`demo-strip arch-${who.archive.kind}`} role="status">{who.archive.label}{who.archive.detail ? ` · ${who.archive.detail}` : ''}</div>}
        </div>
        {page}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
