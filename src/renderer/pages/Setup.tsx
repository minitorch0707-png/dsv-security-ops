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
      <dl className="dl small"><dt>Active model</dt><dd>{d.activeModel ?? 'none'}{d.digest ? ` @ ${String(d.digest).slice(0, 12)}` : ''}</dd><dt>Runtime</dt><dd>{d.version ? `Ollama ${d.version}, loopback only` : 'not responding'}</dd><dt>Last successful local-AI run</dt><dd>{s.lastAiSuccess ? fmt(s.lastAiSuccess) : 'none yet'}{s.aiTest ? ` · last test ${fmt(s.aiTest.atUtc)}: ${s.aiTest.mode === 'ollama' ? `worked (${(s.aiTest.millis / 1000).toFixed(1)} s)` : `template — ${s.aiTest.fallbackReason ?? 'AI off'}`}` : ''}</dd><dt>Last briefing</dt><dd>{d.lastRun ? `${d.lastRun.mode === 'ollama' ? 'Local AI wording' : 'Factual template'}${d.lastRun.fallbackReason ? ' — ' + d.lastRun.fallbackReason : ''}` : 'none yet'}</dd></dl>
      <label className="chk"><input type="checkbox" checked={s.app.ai.enabled} onChange={(e) => save({ aiEnabled: e.target.checked })} /> Use the local Ollama model to phrase highlights (facts, counts and links always come from code)</label>
      <label className="field">Approved model<select value={s.app.ai.model} onChange={(e) => save({ aiModel: e.target.value })}>{s.app.ai.approvedModels.map((m: string) => <option key={m}>{m}</option>)}</select></label>
      {d.state === 'model_missing' && <button disabled={!!busy} onClick={() => run('p', () => api('aiPull'), () => 'Model downloaded')}>{busy === 'p' ? 'Downloading… (a few minutes)' : 'Download approved model'}</button>}
      <p className="small muted">Endpoint {s.app.ai.baseUrl} (loopback only; remote and cloud models are refused). A model problem never delays alerts or the scheduled briefing.</p>
    </Card>
  );
}


function HostedForm({ s, onToast, reload }: { s: any; onToast: (m: string) => void; reload: () => void }) {
  const [url, setUrl] = useState<string>(s.relay.baseUrl);
  const [code, setCode] = useState('');
  const [key, setKey] = useState('');
  const [useKey, setUseKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [steps, setSteps] = useState<{ step: string; ok: boolean; detail: string }[] | null>(null);
  const connected = s.relay.configured && s.relay.hasToken;
  const [open, setOpen] = useState(!connected);
  const clean = code.replace(/[^0-9A-Z]/gi, '').toUpperCase();
  const pair = async () => {
    setBusy(true); setSteps(null); setErr(null);
    try { await api('relayPair', { baseUrl: url, code: clean }); setCode(''); setOpen(false); onToast('Paired. This computer now collects the form responses automatically.'); reload(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const saveKey = async () => {
    setBusy(true); setSteps(null); setErr(null);
    try {
      const t = await api('relayTest', { baseUrl: url, token: key || undefined });
      setSteps(t.steps);
      if (!t.ok) { setErr('The connection test failed — nothing was saved. See the steps below.'); return; }
      await api('relaySave', { baseUrl: url, token: key || undefined });
      setKey(''); setOpen(false); onToast('Connected.'); reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const pilot = /pilot|test/i.test(s.relay.label ?? '');
  const sy = s.health.sync;
  const incoming = !connected ? null
    : sy.consecutiveFailures > 0 ? { tone: 'bad', text: `Not collecting right now — the last check failed: ${sy.lastError}` }
    : !sy.lastSuccessUtc ? { tone: 'info', text: 'Connected. The first check for responses runs within 5 minutes.' }
    : s.counts.records === 0 ? { tone: 'info', text: `Connected and checking every 5 minutes (last check ${fmt(sy.lastSuccessUtc)}). No responses yet — submit a test from a phone.` }
    : { tone: 'ok', text: `Yes — ${s.counts.records} response(s) received, the latest ${fmt(s.lastRecordUtc)}. Last check ${fmt(sy.lastSuccessUtc)}.` };
  const os = navigator.userAgent.includes('Mac') ? 'the Mac Keychain' : navigator.userAgent.includes('Windows') ? 'Windows protected storage' : 'the system key store';
  return (
    <Card title={<>Connect the guard form {connected ? <Chip tone={pilot ? 'warn' : 'ok'}>{pilot ? 'connected — PILOT form' : 'connected'}</Chip> : <Chip tone="warn">not connected</Chip>}</>}>
      {connected && <>
        <table className="tbl" style={{ marginBottom: 10 }}><tbody>
          <tr><th>Connected form</th><td>{s.relay.label ?? 'unlabelled form'}<div className="small mono">{s.relay.formUrl}</div></td></tr>
          <tr><th>Responses coming in?</th><td><span className={`alert-inline tone-${incoming!.tone}`}>{incoming!.text}</span></td></tr>
          <tr><th>Paired</th><td>{s.relay.pairedAtUtc ? fmt(s.relay.pairedAtUtc) : 'with a feed key'}</td></tr>
        </tbody></table>
        <FormQr refreshKey={s.relay.baseUrl + String(s.relay.pairedAtUtc)} />
        <p className="small"><b>Guards never need a code.</b> They scan this QR (or open the link) and fill in the form on their phone. Urgent problems: phone or radio the supervisor directly.</p>
        {!open && <button className="btn-link small" onClick={() => setOpen(true)}>Connect a different form…</button>}
      </>}
      {open && <div className={connected ? "pairbox" : "pairbox first"}>
        {!connected && <ol className="plain small">
          <li><b>Guards never need a code.</b> They scan the QR on the wall and fill in the form on their phone.</li>
          <li><b>This computer is connected once</b>, so it can collect those responses privately. The person who owns the form makes a one-time <b>pairing code</b> for you.</li>
          <li>Enter the form address and the code, then press <b>Pair this computer</b>. The code works once and then expires. This computer makes its own private key and keeps it in {os} — the key is never shown or sent anywhere.</li>
        </ol>}
        {connected && <p className="small">Switching forms (for example from the pilot to the manager's own form)? Enter the new address and a new pairing code. Records from a different form must be exported and cleared first, so pilot and live records never mix.</p>}
        <label className="field">Form address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://dsv-shift-form.example.workers.dev" /></label>
        {!useKey ? <>
          <label className="field">Pairing code<input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCDE-12345" autoComplete="off" spellCheck={false} className="code-input" aria-describedby="code-help" /></label>
          <p id="code-help" className="small muted" style={{ marginTop: -4 }}>10 letters and numbers, from the form owner. The dash is optional.</p>
          <button className="btn-primary" onClick={pair} disabled={busy || !url.trim() || clean.length !== 10}>{busy ? 'Pairing…' : 'Pair this computer'}</button>
        </> : <>
          <label className="field">Feed key {s.relay.hasToken ? <span className="muted">(saved — leave empty to keep it)</span> : null}<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={s.relay.hasToken ? '••••••••••••••••' : 'paste the key'} /></label>
          <button onClick={saveKey} disabled={busy || !url.trim() || (!key && !s.relay.hasToken)}>{busy ? 'Testing…' : 'Test connection and save'}</button>
        </>}
        {err && <div className="alert alert-bad small" role="alert" style={{ marginTop: 10 }}>{err}</div>}
        {steps && <ul className="small" style={{ marginTop: 8 }}>{steps.map((x, i) => <li key={i}><Chip tone={x.ok ? 'ok' : 'bad'}>{x.ok ? 'ok' : 'failed'}</Chip> {x.step} — {x.detail}</li>)}</ul>}
        <details className="small" style={{ marginTop: 10 }}><summary>For the form owner: how to make a pairing code</summary>
          <p>On the computer where the form was deployed (signed in to the Cloudflare account that owns it), in the project folder run:</p>
          <pre className="mono">npm run relay:pair-code -- --minutes 60 --label "Manager PC"</pre>
          <p>It prints a code like <span className="mono">ABCDE-12345</span>. Give it to the person setting up this computer. Each code works once; make a new one for each computer. To disconnect every computer: <span className="mono">npm run relay:pair-code -- --revoke-all</span>.</p>
          <p><button className="btn-link" onClick={() => setUseKey((x) => !x)}>{useKey ? 'Use a pairing code instead' : 'Advanced: use a feed key instead of a code'}</button></p>
        </details>
      </div>}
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

function EmailCard({ onToast }: { onToast: (m: string) => void }) {
  const { data, reload } = useLoad(() => api('emailStatus'), []);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const save = async (p: any, msg: string) => { try { await api('saveEmail', p); onToast(msg); setEdit({}); reload(); } catch (e) { onToast((e as Error).message); } };
  if (!data) return <Card title="Email">Loading…</Card>;
  const c = data.config;
  const field = (k: 'to' | 'supervisorTo', label: string, hint: string) => (
    <label className="small" style={{ display: 'block', marginTop: 6 }}>{label}<br />
      <input style={{ width: '100%' }} placeholder={hint} value={edit[k] ?? c[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} onBlur={() => edit[k] !== undefined && edit[k] !== c[k] && save({ [k]: edit[k] }, 'Saved')} />
    </label>);
  return (
    <Card title={<>Email <Chip tone={c.enabled ? 'ok' : 'muted'}>{c.enabled ? 'on' : 'off'}</Chip></>}>
      <p className="small">Sent by the form service, not from anyone's personal mailbox. Everything is also here in the app. The form service needs email set up first (see the guide); until then nothing can be sent.</p>
      {field('to', 'Deficiency alerts and weekly summary go to (separate several addresses with commas)', 'manager@dsv.com, you@dsv.com')}
      {field('supervisorTo', 'Morning handover goes to (leave blank to use the addresses above)', 'supervisor@dsv.com')}
      <div className="small" style={{ marginTop: 8 }}>Send:
        {Object.entries(data.kinds as Record<string, string>).map(([k, label]) => (
          <label key={k} style={{ display: 'block' }}><input type="checkbox" checked={!!c[k]} onChange={(e) => save({ [k]: e.target.checked }, 'Saved')} /> {label}</label>
        ))}
      </div>
      <label className="small" style={{ display: 'block', marginTop: 6 }}>Morning handover time <input style={{ width: 80 }} value={edit.handoverTime ?? data.handoverTime} onChange={(e) => setEdit({ ...edit, handoverTime: e.target.value })} onBlur={() => edit.handoverTime !== undefined && edit.handoverTime !== data.handoverTime && save({ handoverTime: edit.handoverTime }, 'Saved')} /></label>
      <p style={{ marginTop: 8 }}>{c.enabled
        ? <button className="btn-ghost" onClick={() => save({ enabled: false }, 'Email turned off')}>Turn email off</button>
        : <button onClick={() => save({ enabled: true }, 'Email turned on')}>Turn email on</button>}</p>
      {data.recent.length ? <table className="tbl small"><thead><tr><th>Queued</th><th>Subject</th><th>State</th></tr></thead><tbody>
        {data.recent.map((r: any) => <tr key={r.notification_key}><td>{fmt(r.created_at_utc)}</td><td>{r.subject}</td><td>{r.state === 'delivered' ? 'sent' : r.state}{r.last_error ? <div className="muted">{r.last_error}</div> : null}</td></tr>)}
      </tbody></table> : <p className="small muted">No emails yet.</p>}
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
      <div className="page-h"><div><h1>Setup</h1><p className="sub">Environment <b>{s.environment === 'demo' ? 'DEMO (synthetic)' : 'DSV'}</b> · data folder <code>{s.dataDir}</code></p></div>
        <div className="actions"></div></div>

      <HostedForm s={s} onToast={setToast} reload={reload} />

      <div className="grid-2">
        <Card title="Status" actions={<><button className="btn-ghost" onClick={() => api('runCycle').then((x) => { setToast(x.sync.ok ? `Checked: ${x.sync.ingested} new response(s)` : `Check failed: ${x.sync.errors[0]}`); reload(); }).catch((e) => setToast(e.message))}>Check now</button><button className="btn-ghost" onClick={() => api('exportArchive').then((x) => setToast(x.saved ? `Archive saved: ${x.saved}` : 'Cancelled')).catch((e) => setToast(e.message))}>Export archive</button></>}>
          <table className="tbl"><tbody>
            <tr><th>Records in the archive</th><td>{s.counts.records} response(s) · {s.counts.imports} import(s)</td></tr>
            <tr><th>Next scheduled check</th><td>{h.heartbeat?.nextScheduledUtc ? fmt(h.heartbeat.nextScheduledUtc) : 'after the first cycle'}</td></tr>
            <tr><th>Last successful sync</th><td>{h.sync.lastSuccessUtc ? fmt(h.sync.lastSuccessUtc) : 'never'}{h.sync.lastError ? <div className="small" style={{ color: 'var(--bad)' }}>{h.sync.lastError}</div> : null}</td></tr>
            <tr><th>Last briefing</th><td>{h.lastPublication ? `${h.lastPublication.summaryId} rev ${h.lastPublication.revision} · ${h.lastPublication.state} · ${fmt(h.lastPublication.generatedAtUtc)}` : 'none yet'}</td></tr>
            <tr><th>Briefing wording</th><td><Chip tone={s.ai.ok ? 'ok' : 'muted'}>{s.ai.ok ? 'Local AI (Ollama) + deterministic facts' : 'Deterministic template'}</Chip><div className="small muted">{s.ai.detail}</div></td></tr>
            <tr><th>Excel-import time zone (fallback only)</th><td><input style={{ width: 200 }} defaultValue={s.app.forms.exportTimeZone} onBlur={(e) => e.target.value !== s.app.forms.exportTimeZone && save({ exportTimeZone: e.target.value })} /><div className="small muted">Time zone of the "Completion time" column in the Excel file. Check it against your test submission (see the guide).</div></td></tr>
          </tbody></table>
        </Card>
        <Background onToast={setToast} />
        <Card title="Final weekly PDFs folder">
          <p className="small">At the weekly cutoff the final briefing (PDF + HTML) is saved here automatically, so a manager can open or share it without this app.</p>
          <p className="mono small">{s.outputFolder ?? '—'}</p>
          <button className="btn-ghost" onClick={() => api('chooseOutputFolder').then((r) => { if (!r.cancelled) { setToast(`Folder set: ${r.folder}`); reload(); } }).catch((e) => setToast(e.message))}>Choose folder…</button> <button className="btn-ghost" onClick={() => api('openOutputFolder').catch((e) => setToast(e.message))}>Open folder</button>
        </Card>
        <Card title="Who uses this computer">
          <p className="small">Your name is recorded on every follow-up action you take (acknowledge, assign, close) and shown in the follow-up log on every paired computer.</p>
          <input style={{ width: '100%' }} placeholder="e.g. J. Smith, security supervisor" defaultValue={s.app.operatorName ?? ''} onBlur={(e) => e.target.value.trim() !== (s.app.operatorName ?? '') && save({ operatorName: e.target.value }, 'Name saved')} />
          <p className="small muted">More than one computer can use the same form: pair each one with its own pairing code (Setup → Connect the guard form). They all collect every form, so the briefings, morning handover and audit folder match, and an item closed on one computer is closed on all of them.</p>
        </Card>
        <EmailCard onToast={setToast} />
        <Card title="Audit folder: every form submitted">
          <p className="small">Every form a guard submits is saved here automatically as a dated PDF and a JSON file with all of its answers, sorted by year and month, plus a <b>Follow-up log</b> showing every problem from the form that reported it to the note that closed it. For an audit, open or copy this folder. Nothing is ever deleted; a corrected form is saved next to the original.</p>
          <p className="mono small">{s.formsFolder ?? '—'}</p>
          <p className="small muted">{s.formFilesCount ?? 0} of {s.formsTotal ?? 0} forms saved{(s.formsTotal ?? 0) > (s.formFilesCount ?? 0) ? ' (the rest are saved within a few minutes)' : ''}.</p>
          <button className="btn-ghost" onClick={() => api('chooseFormsFolder').then((r) => { if (!r.cancelled) { setToast(`Folder set: ${r.folder}`); reload(); } }).catch((e) => setToast(e.message))}>Choose folder…</button> <button className="btn-ghost" onClick={() => api('openFormsFolder').catch((e) => setToast(e.message))}>Open folder</button>
        </Card>
      </div>

      <details className="advanced"><summary className="small">Advanced: shifts used to spot a missing form</summary>
        <p className="small muted">Nothing to set up. Each shift's checklist is due by the end of that shift (plus a 1-hour grace period). This list is only used to say which shift did not hand in a form.</p>
        <table className="tbl"><thead><tr><th>Shift</th><th>Starts (local)</th><th>Length</th><th>Days</th></tr></thead><tbody>
          {r.shifts.map((x: any) => <tr key={x.type}><td>{SHIFT_LABEL[x.type]}</td><td>{x.start}</td><td>{x.durationMinutes / 60} h</td><td>{x.startWeekdays.map((d: number) => WD[d]).join(', ')}</td></tr>)}
        </tbody></table>
      </details>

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
