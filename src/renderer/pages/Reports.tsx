import { useEffect, useState } from 'react';
import { api, fmt, fmtDay } from '../api';
import { Card, Chip, ErrorBox, HtmlFrame, RefLink, SHIFT_LABEL, SLOT_LABEL, slotTone, Toast, useLoad } from '../components/ui';

export function Reports({ id, summaryId }: { id?: string; summaryId?: string }) {
  const list = useLoad<any[]>(() => api('publications'), []);
  const [sel, setSel] = useState<string | undefined>(id);
  const [toast, setToast] = useState<string | null>(null);
  const [daily, setDaily] = useState<string>(new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<any>(null);
  const [stale, setStale] = useState('');
  useEffect(() => { setSel(id); }, [id]);
  useEffect(() => {
    if (!list.data) return;
    if (summaryId) { const m = list.data.find((p) => p.summary_id === summaryId); if (m) setSel(m.id); }
    else if (!sel && list.data.length) setSel(list.data.find((p) => p.cadence === 'weekly')?.id ?? list.data[0].id);
  }, [list.data, summaryId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pub = useLoad(() => (sel ? api('publication', { id: sel }) : Promise.resolve(null)), [sel]);
  const doExport = async (kind: string) => { try { const r = await api('export', { kind, id: sel }); if (r.saved) setToast(`Saved ${r.saved}`); } catch (e) { setToast((e as Error).message); } };
  const runNow = async (cadence: string, anchor: string) => {
    try {
      const r = await api('runNow', { cadence, anchor, allowStaleReason: stale || undefined });
      setToast(r.status === 'published' ? `Published ${r.summaryId} revision ${r.revision}` : r.status === 'unchanged' ? `No change since revision ${r.revision} — nothing new published` : r.status === 'held_stale' ? `Held: ${r.reason}` : r.status === 'busy' ? 'Another run holds the lease — try again shortly' : `${r.status}: ${r.reason ?? r.dueUtc ?? ''}`);
      list.reload(); pub.reload();
    } catch (e) { setToast((e as Error).message); }
  };
  const doPreview = async () => { try { setPreview(await api('preview', { cadence: 'daily', anchor: daily })); } catch (e) { setToast((e as Error).message); } };

  const p = pub.data;
  const groups = new Map<string, any[]>();
  for (const x of list.data ?? []) groups.set(x.summary_id, [...(groups.get(x.summary_id) ?? []), x]);
  return (
    <div className="page">
      <div className="page-h"><div><h1>Weekly reports</h1><p className="sub">Published automatically after the final in-period shift and its grace window. Every revision is kept.</p></div></div>
      <ErrorBox error={list.error} />
      <div className="split">
        <div className="split-l">
          <Card title="Briefings">
            {[...groups.entries()].map(([sid, revs]) => (
              <div key={sid} className="publist">
                <div className="pubhead">{sid}</div>
                {revs.map((r) => <button key={r.id} className={`publine ${sel === r.id ? 'sel' : ''}`} onClick={() => { setPreview(null); setSel(r.id); }}>
                  rev {r.revision} · {fmt(r.generated_at_utc, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} <Chip tone={r.state === 'published' ? 'ok' : 'warn'}>{r.state.replace('_', ' ')}</Chip> <span className="muted small">{r.trigger}</span>
                </button>)}
              </div>))}
            {!list.data?.length && <p className="muted">No briefings yet.</p>}
          </Card>
          <Card title="Daily executive snapshot">
            <p className="muted small">On demand, from the same engine. Weekdays have 3 slots and weekend days 2 under the current roster.</p>
            <label className="field">Service date<input type="date" value={daily} onChange={(e) => setDaily(e.target.value)} /></label>
            <button onClick={doPreview}>Preview daily</button>
          </Card>
        </div>
        <div className="split-r">
          {preview && <Card title={`Preview — ${preview.summaryId} (not published)`} actions={<button className="btn-ghost" onClick={() => setPreview(null)}>Close preview</button>}>
            <p className="muted small">Summary mode: {preview.narrative.mode}{preview.narrative.fallbackReason ? ` (${preview.narrative.fallbackReason})` : ''}</p>
            <HtmlFrame html={preview.html} title="Daily preview" />
          </Card>}
          {!preview && p && <>
            <Card title={<>{p.summary_id} · revision {p.revision} <Chip tone={p.state === 'published' ? 'ok' : 'warn'}>{p.state.replace('_', ' ')}</Chip></>} actions={<>
              <button onClick={() => doExport('briefingPdf')}>Export PDF</button>
              <button className="btn-ghost" onClick={() => doExport('briefingHtml')}>HTML</button>
              <button className="btn-ghost" onClick={() => api('export', { kind: 'audit', from: p.period_start, to: p.period_end }).then((r) => r.saved && setToast(`Saved ${r.saved}`)).catch((e) => setToast(e.message))}>Audit scope CSV</button>
              <button className="btn-ghost" onClick={() => runNow(p.cadence, p.period_start)}>Regenerate</button>
            </>}>
              <p className="muted small">Generated {fmt(p.generated_at_utc)} by {p.created_by} ({p.trigger}) · data cutoff {fmt(p.data_cutoff_utc)} · input hash {p.input_hash.slice(0, 12)} · summary {p.mode}{p.model ? ` ${p.model.name}@${(p.model.digest ?? '').slice(7, 19)} (${p.model.promptId})` : ''}{p.narrative.fallbackReason ? ` · fallback: ${p.narrative.fallbackReason}` : ''}</p>
              <details className="small"><summary>Manager-approved stale publication</summary>
                <p>Only when sync is stale and the briefing must go out anyway. The briefing is labelled and the approval audited.</p>
                <input placeholder="Reason (required)" value={stale} onChange={(e) => setStale(e.target.value)} />
              </details>
              <HtmlFrame html={p.html} title="Briefing" />
            </Card>
            <Card title="Audit trace — exact sources frozen in this revision">
              <p className="muted small">Roster {p.snapshot.rosterVersions.join(', ')} · rules {p.snapshot.rulesVersion} · form {p.snapshot.formSchemaVersion} · config {p.snapshot.configVersion} · last sync {fmt(p.snapshot.sync.lastSuccessUtc)}</p>
              <table className="tbl"><thead><tr><th>Slot</th><th>Shift</th><th>Start (local)</th><th>Status</th><th>Source record (revision)</th></tr></thead><tbody>
                {p.snapshot.slots.map((s: any) => {
                  const rep = p.snapshot.reports.find((r: any) => r.id === s.canonicalReportId) ?? p.snapshot.reports.find((r: any) => s.claimantReportIds.includes(r.id));
                  return <tr key={s.slotKey}><td><RefLink kind="slot" id={s.slotKey}>{s.displayId}</RefLink></td><td>{SHIFT_LABEL[s.shiftType]}</td><td>{s.startLocal.replace('T', ' ')}</td><td><Chip tone={slotTone(s.status)}>{SLOT_LABEL[s.status]}</Chip>{s.incompleteInspection && <Chip tone="warn">Not checked item</Chip>}</td>
                    <td>{s.claimantReportIds.length ? p.snapshot.reports.filter((r: any) => s.claimantReportIds.includes(r.id)).map((r: any) => <span key={r.id}><RefLink kind="report" id={r.displayId} /> (r{r.revision}) </span>) : rep ? '' : <span className="muted">none</span>}</td></tr>;
                })}
              </tbody></table>
              {p.snapshot.updates.length > 0 && <p className="small">Updates/corrections in period (not counted for coverage): {p.snapshot.updates.map((u: any) => <span key={u.id}><RefLink kind="report" id={u.displayId} /> </span>)}</p>}
              <p className="small">Exceptions: {p.snapshot.exceptions.map((e: any) => <span key={e.id}><RefLink kind="exception" id={e.displayId} /> </span>)}</p>
              <p className="muted small">Period {fmtDay(p.period_start)} – {fmtDay(p.period_end)}</p>
            </Card>
          </>}
          {!preview && !p && <Card><p className="muted">Select a briefing.</p></Card>}
        </div>
      </div>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
