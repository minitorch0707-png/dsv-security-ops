import { useState } from 'react';
import { api, fmt } from '../api';
import { Card, Chip, ErrorBox, SHIFT_LABEL, Toast, useLoad } from '../components/ui';
import type { AuthInfo } from './Connect';

const CHECK_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'muted'> = { ok: 'ok', warn: 'warn', fail: 'bad', unknown: 'muted' };
const CHECK_WORD: Record<string, string> = { ok: 'OK', warn: 'Attention', fail: 'Problem', unknown: 'Not checked' };

function AccountCard({ onToast }: { onToast: (m: string) => void }) {
  const { data: a, reload } = useLoad<AuthInfo>(() => api('auth.status'), []);
  const [checks, setChecks] = useState<any[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!a || a.environment !== 'dsv') return null;
  const st = a.status;
  const act = async (k: string, fn: () => Promise<any>, ok?: (r: any) => string) => { setBusy(k); try { const r = await fn(); if (ok) onToast(ok(r)); return r; } catch (e) { onToast((e as Error).message); } finally { setBusy(null); reload(); } };
  return (
    <Card title="Microsoft 365 account" actions={<>
      <button className="btn-ghost" disabled={!!busy} onClick={() => act('t', () => api('auth.test'), () => 'Checks finished').then((r) => r && setChecks(r.checks))}>{busy === 't' ? 'Testing…' : 'Test access'}</button>
      <button className="btn-ghost" disabled={!!busy || !st.user?.roles.includes('manager')} onClick={() => act('s', () => api('auth.syncNow'), (r) => `Synced: ${r.sync.ingested} new, ${r.sync.duplicates} already known${r.sync.ok ? '' : ' — sync failed: ' + r.sync.errors[0]}`)}>{busy === 's' ? 'Syncing…' : 'Sync now'}</button>
      <button className="btn-ghost" disabled={!!busy} onClick={() => act('d', () => api('auth.disconnect'), () => 'Disconnected — cached DSV records are locked until you sign in again')}>Disconnect</button>
    </>}>
      <dl className="dl">
        <dt>Signed in as</dt><dd>{st.user ? <>{st.user.name} ({st.user.upn}) <Chip tone="ok">{st.user.roles.join(' · ')}</Chip></> : 'Not signed in'}</dd>
        <dt>Organisation (tenant)</dt><dd className="mono">{st.tenantId ?? '—'} <span className="muted">pinned</span></dd>
        <dt>Last verified</dt><dd>{fmt(st.lastVerifiedUtc)} {st.online === false && <Chip tone="warn">offline</Chip>}</dd>
        <dt>Offline access until</dt><dd>{fmt(st.offlineUntilUtc)} <span className="small muted">(cached records lock after this until you sign in again)</span></dd>
        <dt>Sign-in storage</dt><dd>{st.persistent ? 'Protected by the operating system' : 'Not persisted (no secure storage on this computer)'}</dd>
      </dl>
      {st.message && <p className="alert alert-warn small">{st.message}</p>}
      {checks && <div style={{ marginTop: 10 }}>{checks.map((c) => <div className="checkrow" key={c.id}><b>{c.label}</b><span><Chip tone={CHECK_TONE[c.state]}>{CHECK_WORD[c.state]}</Chip></span><span>{c.detail}{c.fix && <div className="small muted">What to do: {c.fix}</div>}</span></div>)}</div>}
    </Card>
  );
}

function AiCard({ s, save, onToast, reload }: { s: any; save: (p: any, m?: string) => Promise<void>; onToast: (m: string) => void; reload: () => void }) {
  const d = s.aiDiag;
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (k: string, fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(k); try { onToast(ok(await fn())); } catch (e) { onToast((e as Error).message); } finally { setBusy(null); reload(); } };
  const tone = d.state === 'ready' ? 'ok' : d.state === 'disabled' ? 'muted' : d.state === 'last_run_fallback' ? 'warn' : 'bad';
  return (
    <Card title="Local AI (Ollama)" actions={<>
      <button className="btn-ghost" disabled={!!busy} onClick={() => run('c', () => api('aiCheck'), () => 'Checked again')}>Check again</button>
      <button className="btn-ghost" disabled={!!busy || d.state === 'disabled' || d.state === 'not_installed'} onClick={() => run('t', () => api('aiTest'), (r) => r.mode === 'ollama' ? `Local AI worked (${(r.millis / 1000).toFixed(1)} s, ${r.model?.name})` : `Factual template used: ${r.fallbackReason ?? 'AI off'}`)}>{busy === 't' ? 'Testing…' : 'Test now'}</button>
    </>}>
      <p><Chip tone={tone as any}>{d.state.replace(/_/g, ' ')}</Chip> {d.headline}</p>
      {d.steps.map((x: string, i: number) => <p key={i} className="small">• {x}</p>)}
      <dl className="dl small"><dt>Active model</dt><dd>{d.activeModel ?? 'none'}{d.digest ? ` @ ${String(d.digest).slice(0, 12)}` : ''}</dd><dt>Runtime</dt><dd>{d.version ? `Ollama ${d.version}, loopback only` : 'not responding'}</dd><dt>Last briefing</dt><dd>{d.lastRun ? `${d.lastRun.mode === 'ollama' ? 'Local AI wording' : 'Factual template'}${d.lastRun.fallbackReason ? ' — ' + d.lastRun.fallbackReason : ''}` : 'none yet'}</dd></dl>
      <label className="chk"><input type="checkbox" checked={s.app.ai.enabled} onChange={(e) => save({ aiEnabled: e.target.checked })} /> Use the local Ollama model to phrase highlights (facts, counts and links always come from code)</label>
      <label className="field">Approved model<select value={s.app.ai.model} onChange={(e) => save({ aiModel: e.target.value })}>{s.app.ai.approvedModels.map((m: string) => <option key={m}>{m}</option>)}</select></label>
      {d.state === 'model_missing' && <button disabled={!!busy} onClick={() => run('p', () => api('aiPull'), () => 'Model downloaded')}>{busy === 'p' ? 'Downloading… (a few minutes)' : 'Download approved model'}</button>}
      <p className="small muted">Endpoint {s.app.ai.baseUrl} (loopback only; remote and cloud models are refused). A model problem never delays alerts or the scheduled briefing.</p>
    </Card>
  );
}

const WD = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function Setup() {
  const { data: s, error, reload } = useLoad(() => api('setup'), []);
  const [toast, setToast] = useState<string | null>(null);
  const [formUrl, setFormUrl] = useState<string | null>(null);
  const save = async (p: any, msg = 'Saved') => { try { await api('saveSettings', p); setToast(msg); reload(); } catch (e) { setToast((e as Error).message); } };
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!s) return <div className="loading">Loading…</div>;
  const h = s.health;
  const r = s.site.roster[s.site.roster.length - 1];
  const tone = (ok: boolean) => (ok ? 'ok' : 'bad');
  return (
    <div className="page">
      <div className="page-h"><div><h1>Setup &amp; health</h1><p className="sub">Environment <b>{s.environment === 'demo' ? 'DEMO (synthetic)' : 'DSV'}</b> · data folder <code>{s.dataDir}</code></p></div>
        <div className="actions"><button className="btn-ghost" onClick={() => api('switchEnvironment', { env: s.environment === 'demo' ? 'dsv' : 'demo' })}>Switch to {s.environment === 'demo' ? 'DSV' : 'demo'} environment (restarts)</button></div></div>

      <AccountCard onToast={setToast} />

      <div className="grid-2">
        <Card title="Connection status">
          <table className="tbl"><tbody>
            <tr><th>Microsoft 365 intake &amp; storage</th><td>{s.app.sync.source === 'graph' ? <Chip tone={s.app.sync.graph ? 'info' : 'bad'}>{s.app.sync.graph ? 'Graph configured' : 'waiting on tenant setup'}</Chip> : s.app.sync.source === 'demo-local' ? <Chip tone="info">Demo — local simulated cloud</Chip> : <Chip tone="warn">Approved CSV/JSON import (Graph pending)</Chip>}<div className="small muted">Form submissions and SharePoint sync need network access. Cloud alerts run in Microsoft 365 even when this app is closed.</div></td></tr>
            <tr><th>Last successful sync</th><td>{fmt(h.sync.lastSuccessUtc)} {h.syncStale && <Chip tone="bad">stale</Chip>}<div className="small muted">watermark {h.sync.watermark ? String(h.sync.watermark).slice(0, 40) : '—'} {h.sync.lastError && `· last error: ${h.sync.lastError}`}</div></td></tr>
            <tr><th>Worker heartbeat</th><td><Chip tone={h.workerState === 'healthy' ? 'ok' : h.workerState === 'never_run' ? 'muted' : 'bad'}>{h.workerState.replace('_', ' ')}</Chip> {h.heartbeat ? `${h.heartbeat.host} · ${fmt(h.heartbeat.atUtc)} (${h.heartbeatAgeMinutes} min ago)` : ''}<div className="small muted">{h.heartbeat?.lastRun?.message} · recovery: {h.heartbeat?.recovery ?? '—'} · next {fmt(h.heartbeat?.nextScheduledUtc)}</div></td></tr>
            <tr><th>Next weekly briefing</th><td>{fmt(s.nextWeeklyRunUtc)} <span className="small muted">({WD[s.site.schedule.weeklyRunWeekday]} {s.site.schedule.weeklyRunTime} site time, after the last in-period grace window)</span></td></tr>
            <tr><th>Last publication</th><td>{h.lastPublication ? `${h.lastPublication.summaryId} rev ${h.lastPublication.revision} · ${h.lastPublication.state} · ${fmt(h.lastPublication.generatedAtUtc)}` : 'none'}</td></tr>
            <tr><th>Alert delivery</th><td>{s.app.notifications.channel === 'demo' ? 'Demo channel (local file)' : s.app.notifications.channel === 'flow_webhook' ? 'Teams via approved flow' : 'Not configured on this host (production alerts are sent by the Microsoft 365 flow)'} · outbox {Object.entries(h.outbox).map(([k, v]) => `${k} ${v}`).join(', ') || 'empty'} · email <Chip tone="muted">off</Chip></td></tr>
            <tr><th>Report mode</th><td><Chip tone={s.ai.ok ? 'ok' : 'muted'}>{s.ai.ok ? 'Local AI (Ollama, loopback) + deterministic facts' : 'Deterministic template'}</Chip><div className="small muted">{s.ai.detail}. A downloaded model works with the network off; facts never depend on it.</div></td></tr>
          </tbody></table>
        </Card>
        <Card title="Guard form link and QR">
          {s.qr ? <div className="qrbox"><img src={s.qr} alt="QR code for the guard form" /><div><div className="mono">{s.formUrl}</div>
            {s.environment === 'demo' && <p className="alert alert-warn small">Demo form on this computer (127.0.0.1). A phone can only open it if you enable the LAN preview below — synthetic tests only.</p>}
            <button onClick={() => api('signagePdf').then((x) => x.saved && setToast(`Saved ${x.saved}`)).catch((e) => setToast(e.message))}>Print-ready QR sign (PDF)</button></div></div> : <p className="muted">No form link set.</p>}
          <label className="field">Production form link (Microsoft Forms responder link)
            <input value={formUrl ?? s.app.intake.formUrl} onChange={(e) => setFormUrl(e.target.value)} placeholder="https://forms.office.com/r/…" /></label>
          <button className="btn-ghost" onClick={() => save({ formUrl: formUrl ?? s.app.intake.formUrl }, 'Form link saved — regenerate signage')}>Save link</button>
          {s.environment === 'demo' && <label className="chk"><input type="checkbox" checked={s.app.intake.lanPreview} onChange={(e) => save({ lanPreview: e.target.checked }, 'Restart the app to apply LAN preview')} /> LAN preview of the demo form (development option, synthetic data only)</label>}
        </Card>
      </div>

      <Card title={<>Roster <span className="muted">{r.version}</span> {r.exampleTimes && <Chip tone="warn">EXAMPLE clock times — confirm with DSV</Chip>}</>}>
        <p className="small">Site time zone <b>{s.site.timeZone}</b> · week starts {WD[s.site.schedule.weekStartsOn]} · {s.weekSlots} expected slots this week · grace: on time from {s.site.grace.earlyAllowanceMinutes} min before start until {s.site.grace.dueAfterStartMinutes} min after · continuity (next 4 weeks): {s.rosterCheck.length === 0 ? <Chip tone="ok">no gaps or overlaps</Chip> : <Chip tone="bad">{s.rosterCheck.length} gap/overlap issue(s)</Chip>}</p>
        <table className="tbl"><thead><tr><th>Shift</th><th>Code</th><th>Starts (local)</th><th>Length</th><th>Start days</th><th>Belongs to</th></tr></thead><tbody>
          {r.shifts.map((x: any) => <tr key={x.type}><td>{SHIFT_LABEL[x.type]}</td><td>{x.code}</td><td>{x.start}</td><td>{x.durationMinutes / 60} h</td><td>{x.startWeekdays.map((d: number) => WD[d]).join(', ')}</td><td>{x.serviceDateOffsetDays ? `next day's service date (+${x.serviceDateOffsetDays})` : 'same day'}</td></tr>)}
        </tbody></table>
        <p className="small muted">Overrides (holidays, cancellations, extra shifts): {r.overrides.length ? r.overrides.map((o: any) => `${o.serviceDate} ${o.shiftType} ${o.action} — ${o.reason}`).join('; ') : 'none'} · no automatic holiday closure. Edit the roster through the config/admin role (see docs/OPERATOR_RUNBOOK.md).</p>
        {s.rosterCheck.length > 0 && <ul className="small">{s.rosterCheck.slice(0, 6).map((g: any, i: number) => <li key={i}>{g.kind} of {g.minutes} min between {g.between.join(' and ')}</li>)}</ul>}
      </Card>

      <div className="grid-2">
        <AiCard s={s} save={save} onToast={setToast} reload={reload} />
        <Card title={s.environment === 'demo' ? 'Demo controls' : 'Data import (approved dry-run path)'}>
          <button onClick={() => api('importFile').then((x) => !x.cancelled && setToast(`Imported ${x.ingested}, duplicates ${x.duplicates}, errors ${x.errors.length}`)).catch((e) => setToast(e.message))}>Import CSV/JSON export…</button>
          {s.environment === 'demo' && <>
            <button className="btn-ghost" onClick={() => api('demoSeed').then((x) => { setToast(`Loaded ${x.ingested} synthetic submissions`); reload(); }).catch((e) => setToast(e.message))}>Load synthetic data</button>
            <label className="field">Simulate demo alert channel<select value={s.app.notifications.demoMode} onChange={(e) => save({ demoMode: e.target.value })}><option value="ok">Delivers</option><option value="fail">Fails (retries with backoff)</option><option value="timeout">Times out (uncertain — needs reconciliation)</option></select></label>
            <p className="small muted">To reset the demo completely: quit, then run <code>npm run demo:reset</code>. Demo data lives only in the demo environment folder.</p>
          </>}
        </Card>
      </div>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
