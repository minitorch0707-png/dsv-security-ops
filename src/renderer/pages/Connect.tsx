import { useEffect, useState } from 'react';
import { api } from '../api';
import { Chip, Toast } from '../components/ui';
import { logoDataUri, LOGO_ASPECT } from '../../core/brand';

export type AuthInfo = {
  environment: 'demo' | 'dsv'; firstRun: boolean;
  status: { state: string; authorized: boolean; user: { upn: string; name: string; roles: string[] } | null; message: string | null; tenantId: string | null; online: boolean | null; lastVerifiedUtc: string | null; offlineUntilUtc: string | null; persistent: boolean };
  profile: { name: string; tenantId: string; siteUrl: string; hasWorkerApp: boolean; roleModel: string; offlineHours: number } | null;
  providedProfile: { name: string; siteUrl: string } | null; providedProfileError: string | null;
};

export function BrandMark({ width = 110 }: { width?: number }) {
  const h = width / LOGO_ASPECT;
  // Official clear space = one logo height on every side.
  return <img src={logoDataUri('white')} alt="DSV" style={{ width, height: h, padding: h, boxSizing: 'content-box', display: 'block' }} />;
}

function Shell({ children, title, sub }: { children: React.ReactNode; title: string; sub?: string }) {
  return (
    <div className="connect-bg"><div className="connect-card" role="main">
      <div className="connect-head"><BrandMark width={150} /></div>
      <div className="connect-body"><h1>{title}</h1>{sub && <p className="sub">{sub}</p>}{children}</div>
    </div></div>
  );
}

/** First launch: choose the synthetic demo or the real DSV connection. */
export function FirstRun() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const choose = (mode: 'demo' | 'dsv') => { setBusy(true); api('auth.chooseMode', { mode }).catch((e) => { setErr(e.message); setBusy(false); }); };
  return (
    <Shell title="Welcome to DSV Security Operations" sub="How do you want to start?">
      <div className="choice-grid">
        <button className="choice" disabled={busy} onClick={() => choose('dsv')}><b>Connect to DSV</b><span>Use your DSV work account to see real shift reports. Your IT team will have given you a setup file, or it is already installed.</span></button>
        <button className="choice choice-alt" disabled={busy} onClick={() => choose('demo')}><b>Try the demo</b><span>Explore with made-up (synthetic) data. Nothing connects to DSV.</span></button>
      </div>
      {err && <p className="alert alert-bad">{err}</p>}
      <p className="small muted">You can switch later in Setup &amp; health. Demo and DSV data are kept completely separate.</p>
    </Shell>
  );
}

/** DSV environment while not signed in (or the role is missing): everything else is locked. */
export function ConnectScreen({ info, reload }: { info: AuthInfo; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const st = info.status;
  const run = async (label: string, fn: () => Promise<any>) => { setBusy(label); setErrors([]); try { const r = await fn(); if (r?.ok === false && r.errors) setErrors(r.errors); else if (r?.warnings?.length) setToast(r.warnings.join(' ')); } catch (e) { setToast((e as Error).message); } finally { setBusy(null); reload(); } };
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  return (
    <Shell title="Connect your DSV account" sub="Sign in with your DSV work account to see shift reports. You never type a password into this app: Microsoft’s sign-in page opens in your browser.">
      <ol className="steps">
        <li className={info.profile ? 'done' : 'now'}>
          <b>1. DSV setup file</b>
          {info.profile ? <div>Installed: <b>{info.profile.name}</b> <Chip tone="ok">ready</Chip><div className="small muted">{info.profile.siteUrl} · access model: {info.profile.roleModel}</div></div> : (
            <div>
              {info.providedProfile && <p>DSV IT has provided a setup file for <b>{info.providedProfile.name}</b>.<br /><button disabled={!!busy} onClick={() => run('p', () => api('auth.importProfile', { source: 'provided' }))}>Use the file provided by DSV IT</button></p>}
              {info.providedProfileError && <p className="alert alert-bad small">The provided file is not valid: {info.providedProfileError}</p>}
              <button className={info.providedProfile ? 'btn-ghost' : ''} disabled={!!busy} onClick={() => run('p', () => api('auth.importProfile', { source: 'file' }))}>Choose a setup file…</button>
              <div className="small muted">A small file (deployment-profile.json) from DSV IT. It contains no passwords or secrets.</div>
            </div>)}
        </li>
        <li className={st.authorized ? 'done' : info.profile ? 'now' : 'wait'}>
          <b>2. Sign in</b>
          {st.authorized
            ? <div>Signed in as <b>{st.user?.name}</b> ({st.user?.upn}) <Chip tone="ok">{st.user?.roles.join(' · ')}</Chip></div>
            : <div><button disabled={!info.profile || !!busy} onClick={() => run('c', () => api('auth.connect'))}>{busy === 'c' ? 'Waiting for the browser…' : 'Connect with Microsoft'}</button>
              <div className="small muted">Your browser opens Microsoft’s sign-in. Come back here when it says you are signed in.</div></div>}
          {!st.authorized && st.message && <p className={`alert ${st.state === 'denied' ? 'alert-bad' : 'alert-warn'} small`} role="alert">{st.message}</p>}
        </li>
      </ol>
      {errors.length > 0 && <div className="alert alert-bad small" role="alert"><b>That setup file can’t be used:</b><ul>{errors.map((e) => <li key={e}>{e}</li>)}</ul>Ask DSV IT for a corrected file.</div>}
      {!st.persistent && info.profile && <p className="small muted">This computer can’t store your sign-in securely between sessions, so you’ll sign in each time you open the app.</p>}
      <p className="small muted">Want to look around first? <button className="linklike" onClick={() => api('auth.chooseMode', { mode: 'demo' })}>Open the demo instead</button> (restarts the app).</p>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </Shell>
  );
}
