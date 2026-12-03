import { useState } from 'react';
import { api, fmt } from '../api';
import { Card, Chip, CHECK_STATUS_LABEL, checkTone, ErrorBox, HtmlFrame, RefLink, SHIFT_LABEL, sevTone, Toast, useLoad } from '../components/ui';

export function RecordView({ id }: { id: string }) {
  const { data: d, error } = useLoad(() => api('record', { id }), [id]);
  const [toast, setToast] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!d) return <div className="loading">Loading…</div>;
  const r = d.report, n = d.normalized, i = d.intake;
  const demo = i.environment === 'demo';
  return (
    <div className="page">
      <div className="page-h">
        <div><h1>{r.display_id}</h1><p className="sub">{SHIFT_LABEL[r.shift_type] ?? 'Unassigned shift'} · {r.kind.replace('_', ' ')} · revision {r.revision} · <Chip tone={r.status === 'accepted' || r.status === 'linked' ? 'ok' : 'warn'}>{r.status.replace('_', ' ')}</Chip></p></div>
        <div className="actions">
          <button onClick={() => api('export', { kind: 'recordPdf', id: r.id }).then((x) => x.saved && setToast(`Saved ${x.saved}`)).catch((e) => setToast(e.message))}>Export / print PDF</button>
          <button className="btn-ghost" onClick={() => setShowPrint((x) => !x)}>{showPrint ? 'Hide' : 'Show'} print view</button>
          {r.slot_key && <a className="btn btn-ghost" href={`#/archive/slot/${encodeURIComponent(r.slot_key)}`}>Day &amp; slots</a>}
        </div>
      </div>
      {demo && <div className="alert alert-warn">Synthetic demo record — not an authenticated DSV submission (identity self-selected in the demo form).</div>}
      {r.status_reason && <div className="alert alert-info">{r.status_reason}</div>}
      {showPrint && <Card title="Print view"><HtmlFrame html={d.printHtml} title="Record print view" height={900} /></Card>}
      <div className="grid-2">
        <Card title="Shift and provenance">
          <dl className="dl">
            <dt>Shift start date (guard)</dt><dd>{r.shift_start_date ?? '—'}</dd>
            <dt>Service date / week</dt><dd>{r.service_date ?? 'unassigned'} / week of {r.week_start ?? '—'}</dd>
            <dt>Submitted</dt><dd>{fmt(r.submitted_at_utc)} <span className="muted small">source: {i.submitted_at_source} (raw {i.submitted_at_raw})</span></dd>
            <dt>Received / ingested</dt><dd>{fmt(i.received_at_utc)} / {fmt(i.ingested_at_utc)}</dd>
            <dt>Timeliness</dt><dd><Chip tone={r.timeliness === 'late' ? 'warn' : r.timeliness === 'on_time' ? 'ok' : 'muted'}>{r.timeliness.replace('_', ' ')}</Chip></dd>
            <dt>Responder</dt><dd>{r.responder_name} &lt;{r.responder_upn}&gt; <span className="muted small">identity: {i.identity_source}</span></dd>
            <dt>Provider</dt><dd className="small">{i.transport} · form {i.form_id} · response {i.response_id} · schema {i.schema_version} · deliveries {i.delivery_count}</dd>
            <dt>Attestation</dt><dd>{n.attestation.confirmed ? <Chip tone="ok">Confirmed</Chip> : <Chip tone="bad">Not confirmed</Chip>} <span className="small muted">{n.attestation.version}: {n.attestation.text}</span></dd>
            {d.parent && <><dt>Parent</dt><dd><RefLink kind="report" id={d.parent.display_id} /></dd></>}
            {d.children.length > 0 && <><dt>Linked entries</dt><dd>{d.children.map((c: any) => <span key={c.id}><RefLink kind="report" id={c.display_id} /> <span className="muted small">({c.kind})</span> </span>)}</dd></>}
          </dl>
        </Card>
        <Card title="Validation and exceptions">
          {n.issues.length === 0 ? <p className="muted">No validation issues.</p> : <ul>{n.issues.map((x: any, k: number) => <li key={k}><Chip tone={x.severity === 'error' ? 'bad' : x.severity === 'warning' ? 'warn' : 'info'}>{x.severity}</Chip> {x.message}</li>)}</ul>}
          {d.exceptions.length > 0 && <table className="tbl"><tbody>{d.exceptions.map((e: any) => <tr key={e.id}><td><RefLink kind="exception" id={e.display_id} /></td><td>{e.title}</td><td><Chip tone={sevTone(e.severity)}>{e.severity}</Chip></td><td>{e.status}</td></tr>)}</tbody></table>}
        </Card>
      </div>
      {n.checks.length > 0 && <Card title="Start-of-shift checks">
        <table className="tbl"><thead><tr><th>Check</th><th>Status</th></tr></thead><tbody>
          {n.checks.map((c: any) => <tr key={c.key}><td>{c.key.replace(/_/g, ' ')}</td><td><Chip tone={checkTone(c.status)}>{CHECK_STATUS_LABEL[c.status] ?? 'No answer'}</Chip></td></tr>)}
        </tbody></table>
        {n.naReasons && <p className="small"><b>N/A reasons (verbatim):</b> <span className="verbatim">{n.naReasons}</span></p>}
        {n.checkNotes && <p className="small"><b>Notes (verbatim):</b> <span className="verbatim">{n.checkNotes}</span></p>}
      </Card>}
      {n.discrepancy && <Card title={`Discrepancy — guard answered "${n.hasIssueFlag ?? '—'}" to the issue question`}>
        <dl className="dl">
          <dt>Affected (guard)</dt><dd>{n.discrepancy.affectedChecks.join(', ') || '—'}</dd>
          <dt>Affected (from statuses)</dt><dd>{n.discrepancy.derivedAffectedChecks.join(', ') || '—'}</dd>
          <dt>What happened (verbatim)</dt><dd className="verbatim">{n.discrepancy.details ?? '—'}</dd>
          <dt>Observed</dt><dd>{n.discrepancy.observedTime ?? 'unknown'}</dd>
          <dt>Urgency / outage</dt><dd>{n.discrepancy.urgency ?? '—'} / {n.discrepancy.outageCategory ?? '—'}</dd>
          <dt>Immediate action</dt><dd className="verbatim">{n.discrepancy.immediateAction ?? '—'}</dd>
          <dt>State</dt><dd>{n.discrepancy.actionState ?? '—'}</dd>
          <dt>Management notified (guard)</dt><dd>{n.discrepancy.managementNotified ?? '—'} {n.discrepancy.notificationRef ?? ''}</dd>
          <dt>Skipped-check explanation</dt><dd className="verbatim">{n.discrepancy.skippedExplanation ?? '—'}</dd>
        </dl>
      </Card>}
      {n.update && <Card title="Shift update"><dl className="dl"><dt>Kind</dt><dd>{n.update.kind}</dd><dt>Text (verbatim)</dt><dd className="verbatim">{n.update.text}</dd><dt>Event time</dt><dd>{n.update.eventLocal ?? 'unknown'}</dd><dt>Attention</dt><dd>{n.update.attention}</dd><dt>State</dt><dd>{n.update.actionState ?? '—'}</dd></dl></Card>}
      {n.correction && <Card title="Correction request"><dl className="dl"><dt>Refers to</dt><dd>{n.correction.ref}</dd><dt>Reason</dt><dd className="verbatim">{n.correction.reason}</dd><dt>Details</dt><dd className="verbatim">{n.correction.details}</dd></dl><p><a href="#/exceptions/review">Review in the manager queue →</a></p></Card>}
      <Card title="Revision history and audit">
        <table className="tbl"><thead><tr><th>Revision</th><th>When</th><th>Who</th><th>Why</th></tr></thead><tbody>{d.revisions.map((v: any) => <tr key={v.revision}><td>{v.revision}</td><td>{fmt(v.changed_at_utc)}</td><td>{v.changed_by}</td><td>{v.reason}</td></tr>)}</tbody></table>
        <details className="small"><summary>Audit events ({d.audit.length})</summary><ul>{d.audit.map((a: any) => <li key={a.id}>{fmt(a.at_utc)} · {a.actor} · {a.action}</li>)}</ul></details>
        <button className="btn-ghost" onClick={() => setShowRaw((x) => !x)}>{showRaw ? 'Hide' : 'Show'} original submission (restricted)</button>
        {showRaw && <pre className="raw">{JSON.stringify({ answers: i.answers, raw: i.raw }, null, 2)}</pre>}
      </Card>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}
