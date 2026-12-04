import { useEffect, useState } from 'react';
import { api, fmt, fmtDay } from '../api';
import { AskBar } from '../components/AskBar';
import { FormQr } from '../components/FormQr';
import { ImportFormsButton } from '../components/ImportForms';
import { Card, Chip, ErrorBox, HtmlFrame, Kpi, RefLink, sevTone, Toast, useLoad } from '../components/ui';

const SRC: Record<string, string> = { 'hosted-form': 'Hosted phone form', 'forms-export': 'Imported Excel (fallback)', 'demo-local': 'Demo', 'demo-form': 'Demo' };

/** The one reason an empty/failed state is shown, in plain words. */
function stateReason(d: any): { tone: 'bad' | 'warn' | 'info'; text: string } | null {
  const h = d.health, sy = h.sync;
  if (!d.relay.configured) return { tone: 'warn', text: 'The hosted form is not set up yet. Open Setup → Hosted form, enter the form address and one-time pairing code. The QR appears after pairing.' };
  if (!d.relay.hasToken) return { tone: 'warn', text: 'Pair this computer to start receiving submissions. Open Setup → Hosted form.' };
  if (sy.lastError && sy.consecutiveFailures > 0) return { tone: 'bad', text: `The last sync failed (${sy.consecutiveFailures} in a row): ${sy.lastError}. Already-collected records are safe; briefings show the last data received.` };
  if (!sy.lastSuccessUtc) return { tone: 'info', text: 'Waiting for the first sync (runs every 5 minutes while the app or background job is running).' };
  if (d.records === 0) return { tone: 'info', text: 'Connected and syncing. No submissions have arrived yet — scan the QR and submit the form. Briefings appear automatically after the first one.' };
  if (d.records && !d.live.daily && !d.live.weekToDate) return { tone: 'info', text: 'Briefing pending: records are in and the daily and week-to-date briefings are built on the next cycle (within 5 minutes). Use Sync now to build them immediately.' };
  if (d.aiDiag && !['disabled', 'ready', 'last_run_fallback'].includes(d.aiDiag.state)) return { tone: 'warn', text: `Ollama unavailable — ${d.aiDiag.headline} Briefings and chat still work with template wording. ${d.aiDiag.steps[0] ?? ''}` };
  return null;
}

export function Overview() {
  const { data, error, reload } = useLoad(() => api('overview'), []);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdfMsg, setPdfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<'daily' | 'weekToDate'>('daily');
  useEffect(() => { const t = setInterval(reload, 30_000); return () => clearInterval(t); }, [reload]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <div className="loading">Loading…</div>;
  const b = data.briefing, h = data.health, sy = h.sync;
  const reason = stateReason(data);
  const live = data.live[tab];
  const paired = data.relay.configured && data.relay.hasToken;
  const awaitingSubmission = paired && data.records === 0;
  const cw = data.currentWeek.facts;
  const syncNow = async () => { setBusy(true); try { const r = await api('runCycle'); setToast(r.sync.ok ? `Synced: ${r.sync.ingested} new response(s).` : `Sync failed: ${r.sync.errors[0]}`); reload(); } catch (e) { setToast((e as Error).message); } finally { setBusy(false); } };
  const exportPdf = async () => { setBusy(true); setPdfMsg(null); try { const r = await api('export', { kind: 'briefingPdf', id: b.id }); setPdfMsg({ ok: !!r.saved, text: r.saved ? `Saved ${r.saved}` : 'Cancelled' }); } catch (e) { setPdfMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };
  const exportArchive = async () => { try { const r = await api('exportArchive'); setToast(r.saved ? `Archive saved: ${r.saved}` : 'Cancelled'); } catch (e) { setToast((e as Error).message); } };
  const src = data.sources.map((x: any) => `${SRC[x.transport] ?? x.transport} (${x.c})`).join(', ') || 'none yet';

  return (
    <div className="page">
      <div className="page-h">
        <div><h1>Overview</h1><p className="sub">{data.environment === 'demo' ? 'Synthetic demo environment' : 'Live archive'} · wording <Chip tone={data.ai.ok ? 'ok' : 'muted'}>{data.ai.ok ? 'local AI (Ollama)' : 'template (Ollama not running)'}</Chip></p></div>
        <div className="actions"><button className="btn-ghost" onClick={syncNow} disabled={busy}>{busy ? 'Working…' : 'Sync now'}</button><button className="btn-ghost" onClick={exportArchive}>Export archive</button></div>
      </div>

      {!paired && <Card title="Connect your guard form">
        <p>Pair this computer once to receive submissions and print the guard QR code.</p>
        <a className="btn" href="#/setup">Connect form</a>
      </Card>}
      {awaitingSubmission && <Card title="Send your first checklist">
        <FormQr refreshKey={data.relay.baseUrl} />
        <p className="small">Scan the QR with your phone and submit a checklist. New submissions usually appear within five minutes.</p>
      </Card>}

      <Card title="Status">
        <table className="tbl"><tbody>
          <tr><th>Records came from</th><td>{src}</td><th>Records</th><td>{data.records}{data.lastRecord ? <span className="muted"> · latest received {fmt(data.lastRecord)}</span> : null}</td></tr>
          <tr><th>Last successful sync</th><td>{sy.lastSuccessUtc ? fmt(sy.lastSuccessUtc) : <span className="muted">never</span>}</td><th>Next scheduled run</th><td>{h.heartbeat?.nextScheduledUtc ? fmt(h.heartbeat.nextScheduledUtc) : <span className="muted">after the first cycle</span>}</td></tr>
          <tr><th>Connected form</th><td>{data.relay.label ?? (data.relay.configured ? 'unlabelled' : 'none')}{data.relay.formUrl ? <div className="small mono">{data.relay.formUrl}</div> : null}</td><th>Final PDFs saved to</th><td>{data.outputFolder ? <><span className="small mono">{data.outputFolder}</span> <button className="btn-ghost" onClick={() => api('openOutputFolder').catch((e) => setToast(e.message))}>Open folder</button></> : '—'}</td></tr>
          <tr><th>Final weekly briefing</th><td>week of {fmtDay(data.expectedBriefing.periodStart)} scheduled for {fmt(data.expectedBriefing.scheduledUtc)}</td><th>Wording last run</th><td>{b ? (b.mode === 'ollama' ? 'local model' : 'template') : '—'}{data.aiTest ? <span className="muted"> · model test {fmt(data.aiTest.atUtc)}: {data.aiTest.mode === 'ollama' ? `worked (${(data.aiTest.millis / 1000).toFixed(1)} s)` : `template — ${data.aiTest.fallbackReason ?? 'AI off'}`}</span> : <span className="muted"> · no model test yet (Setup → Local AI → Test now)</span>}</td></tr>
        </tbody></table>
        {reason && <div className={`alert alert-${reason.tone} small`} role="status" style={{ marginTop: 10 }}>{reason.text}</div>}
      </Card>

      {paired && !awaitingSubmission && <Card title="Guard form (scan to submit)"><FormQr refreshKey={data.relay.baseUrl} /><p className="small" style={{ marginTop: 8 }}><b>Urgent issue?</b> Guards must phone or radio their supervisor directly — the form is read later.</p></Card>}

      <Card title={<>Live briefings <Chip tone="info">update automatically</Chip></>}
        actions={<><button className={tab === 'daily' ? '' : 'btn-ghost'} onClick={() => setTab('daily')}>Today</button><button className={tab === 'weekToDate' ? '' : 'btn-ghost'} onClick={() => setTab('weekToDate')}>Week to date</button></>}>
        {live ? <>
          <p className="muted small">{tab === 'daily' ? 'Daily snapshot' : 'Week-to-date'} for {fmtDay(live.periodStart)} · built {fmt(live.generatedAtUtc)} from {live.recordCount} record(s) · wording {live.mode === 'ollama' ? 'local model' : 'template'}{live.fallbackReason ? ` (${live.fallbackReason})` : ''}</p>
          <HtmlFrame html={live.html} title="Live briefing" height={1050} />
        </> : <p className="muted">{reason?.text ?? (tab === 'daily' ? 'No daily snapshot is available for today. Check Week to date for earlier submissions.' : 'No week-to-date briefing is available for this week.')}</p>}
      </Card>

      <div className="grid-2">
        <Card title={<>Urgent alerts <Chip tone={data.urgent.length ? 'urgent' : 'ok'}>{data.urgent.length ? `${data.urgent.length} open` : 'none open'}</Chip></>} actions={<a href="#/exceptions">All exceptions →</a>}>
          {data.urgent.length === 0 ? <p className="muted">No open urgent exceptions.</p> : (
            <table className="tbl"><thead><tr><th>Exception</th><th>Category</th><th>Status</th><th>Owner</th><th>First seen</th></tr></thead><tbody>
              {data.urgent.map((e: any) => <tr key={e.id}><td><RefLink kind="exception" id={e.display_id} /><div className="muted small">{e.title}</div></td><td>{e.category.replace(/_/g, ' ')}</td><td><Chip tone={e.status === 'open' ? 'urgent' : 'warn'}>{e.status.replace('_', ' ')}</Chip></td><td>{e.owner ?? <span className="muted">unassigned</span>}</td><td>{fmt(e.first_seen_utc)}</td></tr>)}
            </tbody></table>)}
          {data.reviewCount > 0 && <p><a href="#/exceptions/review">{data.reviewCount} submission(s) need manager review →</a></p>}
        </Card>
        <Card title={`This week so far — ${fmtDay(data.currentWeek.periodStart)}`} actions={<a href={`#/archive/week/${data.currentWeek.periodStart}`}>Week detail →</a>}>
          <div className="kpis">
            <Kpi value={cw.coverage.expected} label="Expected shifts" /><Kpi value={cw.coverage.onTime} label="On time" tone="ok" />
            <Kpi value={cw.coverage.late} label="Late" tone={cw.coverage.late ? 'warn' : undefined} /><Kpi value={cw.coverage.missing} label="Missing" tone={cw.coverage.missing ? 'bad' : undefined} />
            <Kpi value={cw.coverage.validationIssue + cw.coverage.duplicateReview} label="Under review" /><Kpi value={cw.coverage.pending} label="Not yet due" />
          </div>
          <ul className="hl">{cw.highlights.map((x: any) => <li key={x.id}>{x.text}</li>)}</ul>
        </Card>
      </div>

      <Card title="Ask about reports"><AskBar /></Card>

      <Card title={b ? <>Latest final weekly briefing · {b.summaryId} <span className="muted">rev {b.revision}</span> <Chip tone={b.state === 'published' ? 'ok' : 'warn'}>{b.state.replace('_', ' ')}</Chip></> : 'Final weekly briefing'}
        actions={b && <><button className="btn-ghost" onClick={exportPdf} disabled={busy}>Export PDF</button> <a href={`#/reports/${b.id}`}>Open with sources →</a></>}>
        {b ? <>
          <p className="muted small">Generated {fmt(b.generatedAtUtc)} · wording {b.mode === 'ollama' ? 'local model' : 'deterministic template'}{data.finals[0] ? ` · saved files: ${data.finals[0].pdf ?? data.finals[0].html}${data.finals[0].pdfError ? ` (PDF: ${data.finals[0].pdfError})` : ''}` : ''}</p>
          {pdfMsg && <div className={`alert small ${pdfMsg.ok ? '' : 'alert-bad'}`} role="status">{pdfMsg.text}</div>}
          <HtmlFrame html={b.html} title="Weekly briefing" height={1050} />
        </> : <p className="muted">No final weekly briefing yet. It is saved automatically at {fmt(data.expectedBriefing.scheduledUtc)} (and caught up if the computer was off).</p>}
      </Card>
      <details className="small" style={{ margin: '10px 0' }}><summary>Advanced: import a Microsoft Forms Excel export (fallback only)</summary><div style={{ marginTop: 8 }}><ImportFormsButton primary={false} onDone={reload} /></div></details>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
export { sevTone };
