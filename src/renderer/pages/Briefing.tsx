import { useEffect, useState } from 'react';
import { api, fmt, fmtDay } from '../api';
import { BriefBullets, CoverageRow } from '../components/Brief';
import { FormQr } from '../components/FormQr';
import { Card, Chip, ErrorBox, HtmlFrame, Toast, useLoad } from '../components/ui';
import { BRIEFING_KIND_LABEL } from '../../core/labels';

type Tab = 'daily' | 'handover' | 'weekToDate' | 'final';
const TABS: Tab[] = ['daily', 'handover', 'weekToDate', 'final'];
const TAB_LABEL: Record<Tab, string> = { ...BRIEFING_KIND_LABEL, handover: 'Morning handover' };

/** The one reason the briefing is empty or may be out of date, in plain words, with where to go. */
export function stateReason(d: any): { tone: 'bad' | 'warn' | 'info'; text: string; link?: [string, string] } | null {
  const sy = d.health.sync;
  if (!d.relay.configured || !d.relay.hasToken) return { tone: 'warn', text: 'The guard form is not connected to this computer yet. Enter the form address and your pairing code — it takes a minute.', link: ['#/setup', 'Connect the guard form'] };
  if (sy.lastError && sy.consecutiveFailures > 0) return { tone: 'bad', text: `Collecting responses is failing (${sy.consecutiveFailures} attempt(s) in a row): ${sy.lastError}. Records already collected are safe; the briefing shows the last data received.`, link: ['#/setup', 'Check the connection'] };
  if (!sy.lastSuccessUtc) return { tone: 'info', text: 'Connected. Checking for responses for the first time (every 5 minutes while the app or background job runs).' };
  if (d.records === 0) return { tone: 'info', text: 'Connected — waiting for the first submission. Scan the QR and submit the form; the briefing appears by itself within 5 minutes.' };
  if (!d.live.daily && !d.live.weekToDate) return { tone: 'info', text: 'Records are in; the briefing is being built (within 5 minutes).' };
  return null;
}

function Freshness({ d, gen, lastSync }: { d: any; gen?: string; lastSync?: string | null }) {
  const sy = d.health.sync;
  const ls = sy.lastSuccessUtc ?? lastSync;
  const ageMin = ls ? Math.round((Date.now() - Date.parse(ls)) / 60000) : null;
  const tone = sy.consecutiveFailures > 0 ? 'bad' : ageMin === null ? 'muted' : ageMin > 30 ? 'warn' : 'ok';
  return (
    <div className="fresh small" role="status">
      <Chip tone={tone as any}>{tone === 'bad' ? 'Sync failing' : ageMin === null ? 'Not synced yet' : ageMin <= 1 ? 'Up to date' : `Checked ${ageMin} min ago`}</Chip>
      {gen && <span> Briefing built {fmt(gen)}</span>}
      {ls && <span> · last check for responses {fmt(ls)}</span>}
      {d.health.heartbeat?.nextScheduledUtc && <span> · next {fmt(d.health.heartbeat.nextScheduledUtc, { hour: '2-digit', minute: '2-digit', hour12: false })}</span>}
      <span> · {d.records} record(s){d.lastRecord ? `, latest received ${fmt(d.lastRecord)}` : ''}</span>
    </div>
  );
}

function HandoverView() {
  const { data, loading } = useLoad(() => api('handover'), []);
  if (loading && !data) return <div className="loading">Loading…</div>;
  if (!data) return <Card title="Morning handover"><p className="muted">The first morning handover is built at the handover time (06:00 unless changed in Setup → Email). It covers every form received since the previous one: each shift's deficiencies in the guard's words, checks not done, comments, what is still open and what was closed.</p></Card>;
  const c = data.counts;
  return (
    <Card title={<>Morning handover <span className="muted">· {fmtDay(data.date)}</span></>}>
      <p><strong>{c.forms} form(s) · {c.deficiencies} deficienc{c.deficiencies === 1 ? 'y' : 'ies'}{c.urgent ? ` (${c.urgent} urgent)` : ''} · {c.missing} missing · {c.open} open · {c.closed} closed</strong></p>
      <HtmlFrame html={data.html} title="Morning handover" height={900} />
    </Card>
  );
}

export function Briefing({ tab: initial }: { tab?: string }) {
  const { data, error, reload } = useLoad(() => api('overview'), []);
  const [tab, setTab] = useState<Tab>((TABS.includes(initial as Tab) ? initial : 'daily') as Tab);
  const [showFull, setShowFull] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(reload, 15_000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { if (initial && TABS.includes(initial as Tab)) setTab(initial as Tab); }, [initial]);
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <div className="loading">Loading…</div>;
  const reason = stateReason(data);
  const b = tab === 'handover' ? null : tab === 'final' ? data.briefing : data.live[tab];
  const exportPdf = async () => {
    setBusy(true);
    try { const r = tab === 'final' ? await api('export', { kind: 'briefingPdf', id: b.id }) : await api('exportLivePdf', { kind: tab }); setToast(r.saved ? `PDF saved: ${r.saved}` : 'Cancelled'); }
    catch (e) { setToast((e as Error).message); } finally { setBusy(false); }
  };
  const syncNow = async () => { setBusy(true); try { const r = await api('runCycle'); setToast(r.sync.ok ? `Checked: ${r.sync.ingested} new response(s).` : `Check failed: ${r.sync.errors[0]}`); reload(); } catch (e) { setToast((e as Error).message); } finally { setBusy(false); } };
  const period = b ? (tab === 'daily' ? fmtDay(b.periodStart) : `${fmtDay(b.periodStart)} – ${fmtDay(b.periodEnd ?? b.periodStart)}`) : '';
  const wording = b ? (b.mode === 'ollama' ? <Chip tone="ok" title={b.modelLabel ?? ''}>Worded by local AI{b.modelLabel ? ` (${b.modelLabel})` : ''}</Chip> : <Chip tone="muted" title={b.fallbackReason ?? ''}>Template wording{data.aiDiag && !['ready', 'disabled'].includes(data.aiDiag.state) ? ' — Ollama not available' : ''}</Chip>) : null;

  return (
    <div className="page">
      <div className="page-h">
        <div><h1>Briefing</h1><Freshness d={data} gen={b?.generatedAtUtc} lastSync={b?.lastSyncUtc} /></div>
        <div className="actions">
          <div className="seg" role="tablist" aria-label="Which briefing">
            {TABS.map((k) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setShowFull(false); }}>{TAB_LABEL[k]}</button>)}
          </div>
        </div>
      </div>

      {reason && <div className={`alert alert-${reason.tone}`} role="status">{reason.text} {reason.link && <a href={reason.link[0]}>{reason.link[1]} →</a>}</div>}

      {tab === 'handover' ? <HandoverView /> : b ? <>
        <Card title={<>{BRIEFING_KIND_LABEL[tab]} <span className="muted">· {period}</span>{tab === 'final' && <> <span className="muted">· revision {b.revision}</span> <Chip tone={b.state === 'published' ? 'ok' : 'warn'}>{b.state === 'published' ? 'Final' : b.state.replace(/_/g, ' ')}</Chip></>}{tab !== 'final' && <> <Chip tone="info">updates automatically</Chip></>}</>}
          actions={<>{wording}<button className="btn-ghost" onClick={exportPdf} disabled={busy}>Export PDF</button></>}>
          {b.highlights ? <BriefBullets highlights={b.highlights} /> : <p className="muted">This briefing was made by an older version; open the full briefing below.</p>}
          {tab === 'daily' && b.coverage && <p><strong>{b.coverage.submitted} of {b.coverage.expected} shift reports received.</strong> {b.coverage.missing} missing{b.coverage.due ? ` · ${b.coverage.due} still due` : ''}.</p>}
          {tab !== 'daily' && b.coverage && <CoverageRow c={b.coverage} />}
          <div className="brief-more">
            <a href="#/issues">Issues needing attention ({data.openIssues}) →</a>
            <a href={`#/archive/week/${b.periodStart}`}>Shift records for this period →</a>
            <a href="#/ask">Ask a follow-up →</a>
            <button className="btn-link" onClick={() => setShowFull((x) => !x)} aria-expanded={showFull}>{showFull ? 'Hide details' : tab === 'final' ? 'See the full weekly report' : 'See shift details'}</button>
          </div>
          {showFull && <HtmlFrame html={b.html} title={`${BRIEFING_KIND_LABEL[tab]} briefing`} height={1080} />}
          {tab !== 'final' && <p className="small muted" style={{ marginTop: 8 }}>Live briefing from {b.recordCount} record(s). It is rebuilt when new or late reports or corrections arrive. The final weekly briefing is saved automatically on {fmt(data.expectedBriefing.scheduledUtc)}.</p>}
          {tab === 'final' && data.finals[0] && <p className="small muted" style={{ marginTop: 8 }}>Saved automatically to {data.finals[0].pdf ?? data.finals[0].html}{data.finals[0].pdfError ? ` (PDF: ${data.finals[0].pdfError})` : ''}. <a href={`#/reports/${b.id}`}>Earlier weeks and revisions →</a></p>}
        </Card>
      </> : <Card title={TAB_LABEL[tab]}>
        {tab === 'final'
          ? <p>No final weekly briefing yet. The first one is saved automatically on <b>{fmt(data.expectedBriefing.scheduledUtc)}</b> as a PDF in <span className="mono">{data.outputFolder ?? 'Documents/DSV Weekly Briefings'}</span> (caught up if the computer was off). Today and Week to date update as reports arrive.</p>
          : <p className="muted">{reason?.text ?? 'No briefing yet — it is built automatically after the first submission arrives.'}</p>}
        {data.relay.configured && data.records === 0 && <FormQr refreshKey={data.relay.baseUrl} />}
      </Card>}

      <p className="small muted"><button className="btn-link" onClick={syncNow} disabled={busy}>Check for new responses now</button> · Urgent problems: guards phone or radio their supervisor directly — the form is read later.</p>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
