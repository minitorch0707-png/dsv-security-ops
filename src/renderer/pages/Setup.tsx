import { useState } from 'react';
import { api, fmt } from '../api';
import { Card, Chip, ErrorBox, SHIFT_LABEL, Toast, useLoad } from '../components/ui';
import { ImportFormsButton } from '../components/ImportForms';
import { FormQr } from '../components/FormQr';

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


function ShiftTimes({ s, onToast, reload }: { s: any; onToast: (m: string) => void; reload: () => void }) {
  const r = s.site.roster[s.site.roster.length - 1];
  const [t, setT] = useState<Record<string, { start: string; hours: number }>>(() => Object.fromEntries(r.shifts.map((x: any) => [x.type, { start: x.start, hours: x.durationMinutes / 60 }])));
  const confirm = async () => {
    try {
      const times = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { start: v.start, durationMinutes: Math.round(v.hours * 60) }]));
      const res = await api('confirmShiftTimes', { times });
      if (!res.ok) { if (window.confirm(`These times leave gaps or overlaps:\n${res.issues.slice(0, 5).map((g: any) => `${g.kind} of ${g.minutes} min`).join('\n')}\nSave anyway?`)) await api('confirmShiftTimes', { times, acceptGaps: true }); else return; }
      onToast('Shift times confirmed'); reload();
    } catch (e) { onToast((e as Error).message); }
  };
  return (
    <Card title={<>Shift times {r.exampleTimes ? <Chip tone="warn">not confirmed — briefings are blocked until you confirm</Chip> : <Chip tone="ok">confirmed</Chip>}</>}>
      <p className="small muted">Used to judge on-time/late and to find missing shifts. Enter your real start times (24-hour, {s.site.timeZone}) and shift lengths, then confirm.</p>
      <table className="tbl"><thead><tr><th>Shift</th><th>Starts</th><th>Hours</th></tr></thead><tbody>
        {r.shifts.map((x: any) => <tr key={x.type}><td>{SHIFT_LABEL[x.type]}</td>
          <td><input type="time" value={t[x.type].start} onChange={(e) => setT({ ...t, [x.type]: { ...t[x.type], start: e.target.value } })} /></td>
          <td><input type="number" min={1} max={24} step={0.5} style={{ width: 70 }} value={t[x.type].hours} onChange={(e) => setT({ ...t, [x.type]: { ...t[x.type], hours: Number(e.target.value) } })} /></td></tr>)}
      </tbody></table>
      <button onClick={confirm}>Confirm shift times</button>
    </Card>
  );
}

function HostedForm({ s, onToast, reload }: { s: any; onToast: (m: string) => void; reload: () => void }) {
  const [url, setUrl] = useState<string>(s.relay.baseUrl);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<{ step: string; ok: boolean; detail: string }[] | null>(null);
  const [saved, setSaved] = useState(s.relay.configured && s.relay.hasToken);
  const save = async () => {
    setBusy(true); setSteps(null);
    try {
      const t = await api('relayTest', { baseUrl: url, token: key || undefined });
      setSteps(t.steps);
      if (!t.ok) { onToast('The connection test failed — nothing was saved. See the steps below.'); return; }
      await api('relaySave', { baseUrl: url, token: key || undefined });
      setKey(''); setSaved(true); onToast('Connected. The QR is ready below.'); reload();
    } catch (e) { onToast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title={<>Hosted form <Chip tone={saved ? 'ok' : 'warn'}>{saved ? 'connected' : 'not set up'}</Chip></>}>
      <p className="small muted">The phone form and its private response feed run on your own free Cloudflare account (deploy steps: <code>relay/README.md</code>). Paste the form address and the feed key you created. The key is stored encrypted by this computer's operating system and is never shown again.</p>
      <label className="field">Form address (the Worker URL)<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://dsv-shift-form.your-name.workers.dev" /></label>
      <label className="field">Feed key {s.relay.hasToken ? <span className="muted">(saved — leave empty to keep it)</span> : null}<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={s.relay.hasToken ? '••••••••••••••••' : 'paste the key'} /></label>
      <button onClick={save} disabled={busy || !url.trim() || (!key && !s.relay.hasToken)}>{busy ? 'Testing…' : 'Test connection and save'}</button>
      {steps && <ul className="small" style={{ marginTop: 8 }}>{steps.map((x, i) => <li key={i}><Chip tone={x.ok ? 'ok' : 'bad'}>{x.ok ? 'ok' : 'failed'}</Chip> {x.step} — {x.detail}</li>)}</ul>}
      {saved && <div style={{ marginTop: 12 }}><FormQr refreshKey={s.relay.baseUrl + String(saved)} /></div>}
    </Card>
  );
}

function Background({ onToast }: { onToast: (m: string) => void }) {
  const { data, reload } = useLoad(() => api('backgroundStatus'), []);
  const [busy, setBusy] = useState(false);
  const go = async (m: 'backgroundInstall' | 'backgroundRemove') => { setBusy(true); try { const r = await api(m); onToast(r.detail); reload(); } catch (e) { onToast((e as Error).message); } finally { setBusy(false); } };
  return (
    <Card title={<>Background job <Chip tone={data?.installed ? 'ok' : 'warn'}>{data?.installed ? 'installed' : 'not installed'}</Chip></>}>
      <p className="small">With the background job installed, responses are collected and briefings are produced every 5 minutes <b>even when this window is closed</b>, and anything missed while the computer was off is caught up the next time it runs. It runs as you, only while you are logged on; it needs no administrator rights.</p>
      <p className="small muted">{data?.detail ?? 'Checking…'}</p>
      <button disabled={busy || data?.supported === false} onClick={() => go('backgroundInstall')}>{data?.installed ? 'Reinstall' : 'Install background job'}</button> {data?.installed && <button className="btn-ghost" disabled={busy} onClick={() => go('backgroundRemove')}>Remove</button>}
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
        <div className="actions"></div></div>

      <HostedForm s={s} onToast={setToast} reload={reload} />

      <div className="grid-2">
        <Card title="Archive status">
          <table className="tbl"><tbody>
            <tr><th>Records in the archive</th><td>{s.counts.records} response(s) · {s.counts.imports} import(s)</td></tr>
            <tr><th>Last successful sync</th><td>{h.sync.lastSuccessUtc ? fmt(h.sync.lastSuccessUtc) : 'never'}{h.sync.lastError ? <div className="small" style={{ color: 'var(--bad)' }}>{h.sync.lastError}</div> : null}</td></tr>
            <tr><th>Last briefing</th><td>{h.lastPublication ? `${h.lastPublication.summaryId} rev ${h.lastPublication.revision} · ${h.lastPublication.state} · ${fmt(h.lastPublication.generatedAtUtc)}` : 'none yet'}</td></tr>
            <tr><th>Briefing wording</th><td><Chip tone={s.ai.ok ? 'ok' : 'muted'}>{s.ai.ok ? 'Local AI (Ollama) + deterministic facts' : 'Deterministic template'}</Chip><div className="small muted">{s.ai.detail}</div></td></tr>
            <tr><th>Excel-import time zone (fallback only)</th><td><input style={{ width: 200 }} defaultValue={s.app.forms.exportTimeZone} onBlur={(e) => e.target.value !== s.app.forms.exportTimeZone && save({ exportTimeZone: e.target.value })} /><div className="small muted">Time zone of the "Completion time" column in the Excel file. Check it against your test submission (see the guide).</div></td></tr>
          </tbody></table>
        </Card>
        <Background onToast={setToast} />
      </div>

      <ShiftTimes s={s} onToast={setToast} reload={reload} />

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
        <Card title={s.environment === 'demo' ? 'Demo controls' : 'Import'}>
          <ImportFormsButton onDone={reload} />
          {s.environment === 'demo' && <>
            <button className="btn-ghost" onClick={() => api('demoSeed').then((x) => { setToast(`Loaded ${x.ingested} synthetic submissions`); reload(); }).catch((e) => setToast(e.message))}>Load synthetic data</button>
            <label className="field">Simulate demo alert channel<select value={s.app.notifications.demoMode} onChange={(e) => save({ demoMode: e.target.value })}><option value="ok">Delivers</option><option value="fail">Fails (retries with backoff)</option><option value="timeout">Times out (uncertain — needs reconciliation)</option></select></label>
            <p className="small muted">To reset the demo completely: quit, then run <code>npm run demo:reset</code>. Demo data lives only in the demo environment folder.</p>
          </>}
        </Card>
      </div>
      {s.environment === 'dsv' && <Card title="Clear test data">
        <p className="small">Done testing? This deletes <b>every imported response, briefing and audit entry</b> so the archive starts empty again. Your form link and shift times are kept. It cannot be undone (the Excel files you downloaded from Forms are not touched).</p>
        <button className="btn-ghost" onClick={() => { const t = window.prompt('Type RESET to delete all imported records from this app.'); if (t === 'RESET') api('resetArchive', { confirm: 'RESET' }).catch((e) => setToast(e.message)); }}>Clear all imported records…</button>
      </Card>}
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
