import { useState } from 'react';
import { api, fmt } from '../api';
import { Card, Chip, ErrorBox, Modal, RefLink, SHIFT_LABEL, sevTone, Toast, useLoad } from '../components/ui';

export function Exceptions({ focus }: { focus?: string }) {
  const review = focus === 'review';
  const [status, setStatus] = useState('active');
  const list = useLoad<any[]>(() => api('exceptions', { status: focus && !review ? 'all' : status }), [status, focus]);
  const queue = useLoad(() => api('reviewQueue'), []);
  const outbox = useLoad<any[]>(() => api('outbox'), []);
  const [toast, setToast] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { kind: string; exc?: any; rep?: any }>(null);
  const reloadAll = () => { list.reload(); queue.reload(); outbox.reload(); };
  const act = async (id: string, action: string, extra: any = {}) => { try { await api('exceptionAction', { id, action, ...extra }); setToast(`${action} recorded`); reloadAll(); setModal(null); } catch (e) { setToast((e as Error).message); } };
  const rows = (list.data ?? []).filter((e) => !focus || review || e.display_id === focus || e.id === focus);
  return (
    <div className="page">
      <div className="page-h"><div><h1>Exceptions</h1><p className="sub">Detection, delivery, acknowledgment, assignment and closure are tracked separately. Acknowledging is not closing.</p></div>
        <div className="actions"><div className="seg">{[['active', 'Active'], ['open', 'Unacknowledged'], ['resolved', 'Resolved'], ['all', 'All']].map(([k, l]) => <button key={k} className={status === k && !focus ? 'on' : ''} onClick={() => { setStatus(k); if (focus) window.location.hash = '/exceptions'; }}>{l}</button>)}</div>
          <a className={`btn ${review ? '' : 'btn-ghost'}`} href="#/exceptions/review">Review queue ({(queue.data?.reports.length ?? 0)})</a>
          <button className="btn-ghost" onClick={() => api('export', { kind: 'exceptions' }).then((r) => r.saved && setToast(`Saved ${r.saved}`))}>Export CSV</button></div></div>
      <ErrorBox error={list.error} />
      {review ? <ReviewQueue data={queue.data} reload={reloadAll} setToast={setToast} /> : <>
        <Card>
          <table className="tbl"><thead><tr><th>Priority</th><th>Exception</th><th>Kind</th><th>Status</th><th>Owner / due</th><th>Shifts</th><th>Alert</th><th>Timeline</th><th /></tr></thead><tbody>
            {rows.map((e) => <tr key={e.id} className={focus === e.display_id ? 'focusrow' : ''}>
              <td><Chip tone={sevTone(e.severity)}>{e.severity}</Chip></td>
              <td><RefLink kind="exception" id={e.display_id} /><div className="small">{e.title}</div></td>
              <td className="small">{e.kind.replace('_', ' ')}<br /><span className="muted">{e.category.replace(/_/g, ' ')}</span></td>
              <td><Chip tone={e.status === 'resolved' ? 'ok' : e.status === 'open' ? (e.urgent ? 'urgent' : 'bad') : 'warn'}>{e.status.replace('_', ' ')}</Chip></td>
              <td className="small">{e.owner ?? <span className="muted">unassigned</span>}{e.due_date ? <><br />due {e.due_date}</> : null}</td>
              <td className="small">{e.occurrences.map((o: any) => o.display_id ? <div key={o.report_id}><RefLink kind="report" id={o.display_id} /></div> : <div key={o.slot_key}><RefLink kind="slot" id={o.slot_key}>{o.slot_key.split('|').slice(1, 3).join(' ')}</RefLink></div>)}</td>
              <td className="small">{e.notifications.map((n: any) => <div key={n.id}><Chip tone={n.state.startsWith('delivered') ? 'ok' : n.state === 'queued' || n.state === 'sending' ? 'info' : 'bad'}>{n.state.replace(/_/g, ' ')}</Chip>{n.last_error ? <div className="muted">{n.last_error}</div> : null}</div>)}{!e.notifications.length && <span className="muted">none</span>}</td>
              <td className="small">detected {fmt(e.first_seen_utc)}{e.acknowledged_at_utc && <><br />ack {fmt(e.acknowledged_at_utc)} by {e.acknowledged_by}</>}{e.resolved_at_utc && <><br />closed {fmt(e.resolved_at_utc)} by {e.resolved_by}</>}</td>
              <td className="rowact">
                {e.status === 'open' && <button onClick={() => act(e.id, 'acknowledge')}>Acknowledge</button>}
                {e.status !== 'resolved' && <button className="btn-ghost" onClick={() => setModal({ kind: 'assign', exc: e })}>Assign</button>}
                {e.status !== 'resolved' && <button className="btn-ghost" onClick={() => setModal({ kind: 'progress', exc: e })}>Note</button>}
                {e.status !== 'resolved' && <button className="btn-ghost" onClick={() => setModal({ kind: 'resolve', exc: e })}>Resolve</button>}
                {e.status === 'resolved' && <button className="btn-ghost" onClick={() => act(e.id, 'reopen')}>Reopen</button>}
                <button className="btn-ghost" onClick={() => setModal({ kind: 'history', exc: e })}>History</button>
              </td></tr>)}
          </tbody></table>
          {!rows.length && <p className="muted">No exceptions in this view.</p>}
        </Card>
        <Card title="Notification delivery (outbox)">
          <p className="muted small">Production urgent alerts are sent by the Microsoft 365 flow and continue while this app is closed. Uncertain deliveries are never retried blindly — reconcile them here.</p>
          <table className="tbl"><thead><tr><th>Exception</th><th>Channel</th><th>State</th><th>Attempts</th><th>Last error</th><th>Updated</th><th /></tr></thead><tbody>
            {(outbox.data ?? []).map((n) => <tr key={n.id}><td>{n.display_id ? <RefLink kind="exception" id={n.display_id} /> : n.notification_key}</td><td>{n.channel}</td><td><Chip tone={n.state.startsWith('delivered') ? 'ok' : n.state === 'uncertain' || n.state === 'failed' ? 'bad' : 'info'}>{n.state.replace(/_/g, ' ')}</Chip></td><td>{n.attempts}</td><td className="small">{n.last_error}</td><td>{fmt(n.updated_at_utc)}</td>
              <td>{(n.state === 'uncertain' || n.state === 'failed') && <><button className="btn-ghost" onClick={() => api('reconcileNotification', { id: n.id, decision: 'mark_delivered', note: 'Confirmed received in channel' }).then(reloadAll)}>Mark delivered</button><button className="btn-ghost" onClick={() => api('reconcileNotification', { id: n.id, decision: 'retry', note: 'Not received; retry' }).then(reloadAll)}>Retry</button></>}</td></tr>)}
          </tbody></table>
        </Card>
      </>}
      {modal?.kind === 'assign' && <AssignModal exc={modal.exc} onClose={() => setModal(null)} onSave={(owner, dueDate) => act(modal.exc.id, 'assign', { owner, dueDate: dueDate || undefined })} />}
      {(modal?.kind === 'resolve' || modal?.kind === 'progress') && <NoteModal title={modal.kind === 'resolve' ? `Resolve ${modal.exc.display_id}` : `Progress note — ${modal.exc.display_id}`} evidence={modal.kind === 'resolve'} onClose={() => setModal(null)} onSave={(note, evidence) => act(modal.exc.id, modal.kind, { note, evidence: evidence || undefined })} />}
      {modal?.kind === 'history' && <Modal title={`History — ${modal.exc.display_id}`} onClose={() => setModal(null)}><ul>{modal.exc.events.map((ev: any) => <li key={ev.id}>{fmt(ev.at_utc)} · <b>{ev.action}</b> · {ev.actor}{ev.note ? ` — ${ev.note}` : ''}</li>)}</ul>{modal.exc.resolution_note && <p><b>Resolution:</b> {modal.exc.resolution_note} {modal.exc.resolution_evidence && `(evidence: ${modal.exc.resolution_evidence})`}</p>}</Modal>}
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}

function AssignModal({ exc, onClose, onSave }: { exc: any; onClose: () => void; onSave: (o: string, d: string) => void }) {
  const [owner, setOwner] = useState(exc.owner ?? '');
  const [due, setDue] = useState(exc.due_date ?? '');
  return <Modal title={`Assign ${exc.display_id}`} onClose={onClose}>
    <label className="field">Owner<input autoFocus value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Person or team" /></label>
    <label className="field">Due date (optional)<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
    <button disabled={!owner.trim()} onClick={() => onSave(owner.trim(), due)}>Save</button>
  </Modal>;
}
function NoteModal({ title, evidence, onClose, onSave }: { title: string; evidence: boolean; onClose: () => void; onSave: (n: string, e: string) => void }) {
  const [note, setNote] = useState('');
  const [ev, setEv] = useState('');
  return <Modal title={title} onClose={onClose}>
    <label className="field">{evidence ? 'Resolution note (required)' : 'Note'}<textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} /></label>
    {evidence && <label className="field">Evidence reference (work order, photo ref, …)<input value={ev} onChange={(e) => setEv(e.target.value)} /></label>}
    <button disabled={note.trim().length < 3} onClick={() => onSave(note.trim(), ev.trim())}>Save</button>
  </Modal>;
}

function ReviewQueue({ data, reload, setToast }: { data: any; reload: () => void; setToast: (s: string) => void }) {
  const [sel, setSel] = useState<any>(null);
  if (!data) return <div className="loading">Loading…</div>;
  const bySlot = new Map<string, any[]>();
  for (const r of data.reports.filter((x: any) => x.status === 'duplicate_review')) bySlot.set(r.slot_key, [...(bySlot.get(r.slot_key) ?? []), r]);
  return <>
    <Card title={`Duplicate claims (${bySlot.size})`}>
      <p className="muted small">Two different responses claim the same shift. Neither counts toward completion until you choose the canonical record. The other is kept as superseded.</p>
      {[...bySlot.entries()].map(([slot, reps]) => <div key={slot} className="collision"><b>{slot.split('|').slice(1, 3).join(' · ')}</b>
        {reps.map((r) => <div key={r.id} className="collrow"><RefLink kind="report" id={r.display_id} /> <span className="small muted">{r.responder_upn} · submitted {fmt(r.submitted_at_utc)}</span> <button className="btn-ghost" onClick={() => setSel({ ...r, mode: 'canon', slot })}>Make canonical</button></div>)}
      </div>)}
      {!bySlot.size && <p className="muted">None.</p>}
    </Card>
    <Card title="Needs review">
      <table className="tbl"><thead><tr><th>Record</th><th>Type</th><th>Guard said</th><th>Issues</th><th>Submitted</th><th /></tr></thead><tbody>
        {data.reports.filter((r: any) => r.status !== 'duplicate_review').map((r: any) => <tr key={r.id}><td><RefLink kind="report" id={r.display_id} /></td><td>{r.kind.replace('_', ' ')}<br /><span className="small muted">{r.status.replace('_', ' ')}</span></td><td className="small">{r.shift_start_date ?? '—'} · {SHIFT_LABEL[r.shift_type] ?? r.shift_type ?? '—'}</td>
          <td className="small">{r.issues.filter((i: any) => i.severity !== 'info').map((i: any, k: number) => <div key={k}>{i.message}</div>)}{r.correction && <div><b>Correction:</b> {r.correction.details} ({r.correction.reason})</div>}</td><td>{fmt(r.submitted_at_utc)}</td>
          <td>{r.kind === 'start_checklist' && <button className="btn-ghost" onClick={() => setSel({ ...r, mode: 'assign' })}>Assign / accept</button>}{r.kind === 'correction' && r.parent_report_id && <button className="btn-ghost" onClick={() => setSel({ ...r, mode: 'correct' })}>Apply correction</button>}</td></tr>)}
      </tbody></table>
    </Card>
    {sel?.mode === 'assign' && <AssignSlot rep={sel} onClose={() => setSel(null)} done={(m) => { setToast(m); setSel(null); reload(); }} />}
    {sel?.mode === 'canon' && <CanonModal rep={sel} onClose={() => setSel(null)} done={(m) => { setToast(m); setSel(null); reload(); }} />}
    {sel?.mode === 'correct' && <ApplyCorrection rep={sel} onClose={() => setSel(null)} done={(m) => { setToast(m); setSel(null); reload(); }} />}
  </>;
}

function AssignSlot({ rep, onClose, done }: { rep: any; onClose: () => void; done: (m: string) => void }) {
  const [d, setD] = useState(rep.shift_start_date ?? rep.submitted_at_utc.slice(0, 10));
  const [slot, setSlot] = useState(rep.slot_key ?? '');
  const [why, setWhy] = useState('');
  const c = useLoad<any[]>(() => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? api('candidateSlots', { date: d }) : Promise.resolve([])), [d]);
  return <Modal title={`Assign ${rep.display_id} to a shift`} onClose={onClose}>
    <p className="small">The original submission is kept; this records a new revision with your rationale.</p>
    <label className="field">Around date<input type="date" value={d} onChange={(e) => setD(e.target.value)} /></label>
    <label className="field">Shift slot<select value={slot} onChange={(e) => setSlot(e.target.value)}><option value="">Choose…</option>{(c.data ?? []).map((s) => <option key={s.slotKey} value={s.slotKey}>{s.displayId} · {SHIFT_LABEL[s.shiftType]} · starts {s.startLocal.replace('T', ' ')}</option>)}</select></label>
    <label className="field">Rationale (required)<textarea value={why} onChange={(e) => setWhy(e.target.value)} /></label>
    <button disabled={!slot || !why.trim()} onClick={() => api('acceptReport', { reportId: rep.id, slotKey: slot, rationale: why }).then(() => done('Assigned')).catch((e) => done(e.message))}>Save</button>
  </Modal>;
}

function ApplyCorrection({ rep, onClose, done }: { rep: any; onClose: () => void; done: (m: string) => void }) {
  const [key, setKey] = useState('');
  const [status, setStatus] = useState('issue_found');
  const [why, setWhy] = useState(`Guard correction: ${rep.correction?.reason ?? ''}`);
  return <Modal title={`Apply correction ${rep.display_id}`} onClose={onClose}>
    <p className="small"><b>Guard asked:</b> {rep.correction?.details}</p>
    <label className="field">Check to change (optional)<select value={key} onChange={(e) => setKey(e.target.value)}><option value="">No check change</option>{['perimeter_fence', 'loaded_trailer_security', 'exterior_dock_doors', 'personnel_access_doors', 'cctv', 'truck_security', 'unloaded_unattended_trailers', 'facility_observations', 'yard_and_barriers', 'exterior_lighting', 'site_gates'].map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}</select></label>
    {key && <label className="field">New status<select value={status} onChange={(e) => setStatus(e.target.value)}>{['good', 'issue_found', 'not_applicable', 'not_checked'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></label>}
    <label className="field">Rationale (required)<textarea value={why} onChange={(e) => setWhy(e.target.value)} /></label>
    <button disabled={!why.trim()} onClick={() => api('applyCorrection', { correctionReportId: rep.id, parentReportId: rep.parent_report_id, checks: key ? [{ key, status }] : [], shiftStartDate: rep.correction?.correctedShiftStartDate ?? undefined, shiftType: rep.correction?.correctedShiftType ?? undefined, rationale: why }).then(() => done('Correction applied as a new revision')).catch((e) => done(e.message))}>Apply as new revision</button>
  </Modal>;
}

function CanonModal({ rep, onClose, done }: { rep: any; onClose: () => void; done: (m: string) => void }) {
  const [why, setWhy] = useState('');
  return <Modal title={`Make ${rep.display_id} canonical`} onClose={onClose}>
    <p className="small">The other claimant(s) for this shift are kept, marked superseded, with your rationale.</p>
    <label className="field">Rationale (required)<textarea autoFocus value={why} onChange={(e) => setWhy(e.target.value)} /></label>
    <button disabled={!why.trim()} onClick={() => api('resolveCollision', { slotKey: rep.slot, reportId: rep.id, rationale: why }).then(() => done('Canonical record recorded')).catch((e) => done(e.message))}>Confirm</button>
  </Modal>;
}
