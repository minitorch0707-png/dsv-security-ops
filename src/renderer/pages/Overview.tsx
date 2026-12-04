import { useState } from 'react';
import { api, fmt, fmtDay } from '../api';
import { ImportFormsButton } from '../components/ImportForms';
import { Card, Chip, ErrorBox, HtmlFrame, Kpi, RefLink, sevTone, Toast, useLoad } from '../components/ui';

export function Overview() {
  const { data, error, reload } = useLoad(() => api('overview'), []);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [week, setWeek] = useState<string | null>(null);
  const [pdfMsg, setPdfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <div className="loading">Loading…</div>;
  const b = data.briefing;
  const wk = week ?? data.expectedBriefing.periodStart;
  const makePdf = async () => { setBusy(true); setPdfMsg(null); try { const r = await api('weeklyPdf', { anchor: wk }); setPdfMsg(r.status === 'refused' ? { ok: false, text: r.reason + ' Open Setup → Shift times.' } : r.saved ? { ok: true, text: `Saved ${r.draft ? 'PREVIEW (this week is not finished yet)' : `${r.summaryId} rev ${r.revision}`} — ${r.mode === 'ollama' ? 'local AI wording' : 'template wording'} — to ${r.saved}` } : { ok: false, text: r.reason ?? 'Cancelled' }); reload(); } catch (e) { setPdfMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };

  const cw = data.currentWeek.facts;
  const runCycle = async () => { setBusy(true); try { const r = await api('runCycle'); setToast(`Cycle complete: ${r.publications.filter((p: any) => p.result === 'published').length} published, ${r.dispatch.delivered} alert(s) delivered.`); reload(); } catch (e) { setToast((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="page">
      <div className="page-h">
        <div><h1>Overview</h1><p className="sub">{data.environment === 'demo' ? 'Synthetic demo environment' : 'Live archive'} · summary wording <Chip tone={data.ai.ok ? 'ok' : 'muted'}>{data.ai.ok ? 'local AI (Ollama)' : 'template (Ollama not running)'}</Chip></p></div>
        <div className="actions"><button className="btn-ghost" onClick={runCycle} disabled={busy}>{busy ? 'Working…' : 'Refresh checks'}</button></div>
      </div>

      <Card title="Weekly workflow">
        <ol className="small" style={{ margin: '0 0 10px 18px' }}>
          <li>In Microsoft Forms open the checklist form → <b>Responses</b> → <b>Open in Excel</b> (downloads an .xlsx).</li>
          <li>Click <b>Import Forms Responses</b> and choose that file. Repeat imports are safe.</li>
          <li>Choose the week and click <b>Create weekly PDF</b>. The PDF can be opened or emailed — no account needed.</li>
        </ol>
        <div className="row" style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <ImportFormsButton onDone={reload} />
          <div><label className="field" style={{ display: 'inline-block', marginRight: 8 }}>Week starting (Monday)<input type="date" value={wk} onChange={(e) => setWeek(e.target.value)} /></label>
            <button onClick={makePdf} disabled={busy || !data.goLive}>{busy ? 'Working…' : 'Create weekly PDF'}</button>
            {!data.goLive && <div className="small muted">Import responses first.</div>}
            {pdfMsg && <div className={`alert small ${pdfMsg.ok ? '' : 'alert-bad'}`} role="status">{pdfMsg.text}</div>}</div>
        </div>
        <p className="small" style={{ marginTop: 10 }}><b>Urgent issue?</b> Guards must phone or radio their supervisor directly. This app only sees responses after you import them.</p>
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
            <Kpi value={cw.coverage.expected} label="Expected shifts" />
            <Kpi value={cw.coverage.onTime} label="On time" tone="ok" />
            <Kpi value={cw.coverage.late} label="Late" tone={cw.coverage.late ? 'warn' : undefined} />
            <Kpi value={cw.coverage.missing} label="Missing" tone={cw.coverage.missing ? 'bad' : undefined} />
            <Kpi value={cw.coverage.validationIssue + cw.coverage.duplicateReview} label="Under review" />
            <Kpi value={cw.coverage.pending} label="Not yet due" />
          </div>
          <ul className="hl">{cw.highlights.map((x: any) => <li key={x.id}>{x.text}</li>)}</ul>
        </Card>
      </div>

      <Card title={b ? <>Latest weekly briefing · {b.summaryId} <span className="muted">rev {b.revision}</span> <Chip tone={b.state === 'published' ? 'ok' : 'warn'}>{b.state.replace('_', ' ')}</Chip></> : 'Weekly briefing'}
        actions={b && <><a href={`#/reports/${b.id}`}>Open with sources →</a></>}>
        {b ? <>
          <p className="muted small">Generated {fmt(b.generatedAtUtc)} · summary {b.mode === 'ollama' ? 'local model' : 'deterministic template'} · next scheduled run for week of {fmtDay(data.expectedBriefing.periodStart)}: {fmt(data.expectedBriefing.scheduledUtc)}</p>
          <HtmlFrame html={b.html} title="Weekly briefing" height={1050} />
        </> : <p className="muted">No briefing yet. Import the Forms responses, then create the weekly PDF.</p>}
      </Card>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
export { sevTone };
