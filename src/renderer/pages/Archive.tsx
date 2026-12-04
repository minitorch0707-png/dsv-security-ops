import { useMemo, useState } from 'react';
import { api, fmt, fmtDay, localWall, navigate } from '../api';
import { Card, Chip, ErrorBox, RefLink, SHIFT_LABEL, SLOT_LABEL, slotTone, Toast, useLoad } from '../components/ui';

const pad = (n: number) => String(n).padStart(2, '0');
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const mondayOf = (d: string) => { const x = new Date(d + 'T00:00:00Z'); const wd = (x.getUTCDay() + 6) % 7; return addDays(d, -wd); };
const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function Archive({ view, arg }: { view?: string; arg?: string }) {
  if (view === 'search') return <Search q={arg ?? ''} />;
  if (view === 'day' && arg) return <Day date={arg} />;
  if (view === 'slot' && arg) return <Day date={arg.split('|')[1]} focus={arg} />;
  if (view === 'week' && arg) return <ListView from={arg} to={addDays(arg, 6)} />;
  if (view === 'list') return <ListView from={arg ?? mondayOf(todayLocal())} to={addDays(arg ?? mondayOf(todayLocal()), 6)} />;
  return <Calendar month={arg ?? todayLocal().slice(0, 7)} />;
}

function Header({ mode, extra }: { mode: 'calendar' | 'list'; extra?: React.ReactNode }) {
  return <div className="page-h"><div><h1>Shift archive</h1><p className="sub">By service date (overnights belong to the day they end in; configurable). Click a day for its scheduled slots and source records.</p></div>
    <div className="actions"><div className="seg" role="tablist"><a role="tab" aria-selected={mode === 'calendar'} className={mode === 'calendar' ? 'on' : ''} href="#/archive">Calendar</a><a role="tab" aria-selected={mode === 'list'} className={mode === 'list' ? 'on' : ''} href="#/archive/list">List</a></div>{extra}</div></div>;
}

function Calendar({ month }: { month: string }) {
  const { data, error } = useLoad(() => api('calendar', { month }), [month]);
  const [y, m] = month.split('-').map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
  const next = m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
  const first = `${month}-01`;
  const start = mondayOf(first);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const byDate = new Map<string, any>((data?.days ?? []).map((d: any) => [d.date, d]));
  const monthName = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
  const today = todayLocal();
  return (
    <div className="page">
      <Header mode="calendar" extra={<><a className="btn btn-ghost" href={`#/archive/calendar/${prev}`}>← Prev</a><strong className="monthname">{monthName}</strong><a className="btn btn-ghost" href={`#/archive/calendar/${next}`}>Next →</a></>} />
      <ErrorBox error={error} />
      <div className="legend small">
        {['complete_on_time', 'complete_late', 'missing', 'received_validation_issue', 'duplicate_review', 'pending'].map((s) => <Chip key={s} tone={slotTone(s)}>{SLOT_LABEL[s]}</Chip>)}
        <span>⚠ = security issue reported</span>
      </div>
      <div className="cal" role="grid" aria-label={`Service calendar ${monthName}`}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="cal-h" role="columnheader">{d}</div>)}
        {days.map((d) => {
          const info = byDate.get(d);
          const inMonth = d.startsWith(month);
          return (
            <button key={d} role="gridcell" className={`cal-d ${inMonth ? '' : 'out'} ${d === today ? 'today' : ''}`} onClick={() => navigate(`/archive/day/${d}`)} aria-label={`${fmtDay(d)}: ${info ? info.slots.map((s: any) => `${SHIFT_LABEL[s.shiftType]} ${SLOT_LABEL[s.status]}`).join(', ') : 'no slots'}`}>
              <div className="cal-n">{Number(d.slice(8))}</div>
              {info?.slots.map((s: any) => <div key={s.slotKey} className={`cal-s tone-${slotTone(s.status)}`}>{s.displayId.slice(-2)} {SLOT_LABEL[s.status]}{s.securityIssues ? ' ⚠' : ''}</div>)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ListView({ from, to }: { from: string; to: string }) {
  const [f, setF] = useState({ shift: '', status: '', issues: false });
  const { data, error } = useLoad(() => api('range', { from, to }), [from, to]);
  const [toast, setToast] = useState<string | null>(null);
  const rows = useMemo(() => (data?.days ?? []).flatMap((d: any) => d.slots.map((s: any) => ({ ...s, date: d.date }))).filter((s: any) => (!f.shift || s.shiftType === f.shift) && (!f.status || s.status === f.status) && (!f.issues || s.securityIssues > 0)), [data, f]);
  return (
    <div className="page">
      <Header mode="list" extra={<><a className="btn btn-ghost" href={`#/archive/week/${addDays(from, -7)}`}>← Prev week</a><strong>{fmtDay(from)} – {fmtDay(to)}</strong><a className="btn btn-ghost" href={`#/archive/week/${addDays(from, 7)}`}>Next week →</a></>} />
      <ErrorBox error={error} />
      <div className="filters">
        <label>Shift <select value={f.shift} onChange={(e) => setF({ ...f, shift: e.target.value })}><option value="">All</option>{Object.entries(SHIFT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Completeness <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All</option>{Object.entries(SLOT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="chk"><input type="checkbox" checked={f.issues} onChange={(e) => setF({ ...f, issues: e.target.checked })} /> With security issues</label>
        <button className="btn-ghost" onClick={() => api('export', { kind: 'audit', from, to }).then((r) => r.saved && setToast(`Saved ${r.saved}`)).catch((e) => setToast(e.message))}>Export week audit scope (CSV)</button>
      </div>
      <Card>
        <table className="tbl"><thead><tr><th>Service date</th><th>Slot ID</th><th>Shift</th><th>Scheduled start</th><th>Status</th><th>Source</th><th>Issues</th><th>Updates</th></tr></thead><tbody>
          {rows.map((s: any) => <tr key={s.slotKey}><td><a href={`#/archive/day/${s.date}`}>{fmtDay(s.date)}</a></td><td>{s.displayId}</td><td>{SHIFT_LABEL[s.shiftType]}</td><td>{localWall(s.startLocal)}{s.dstNote && <Chip tone="info" title={s.dstNote}>DST</Chip>}</td>
            <td><Chip tone={slotTone(s.status)}>{SLOT_LABEL[s.status]}</Chip>{s.incompleteInspection && <Chip tone="warn">Not checked item</Chip>}</td>
            <td>{s.claimants.length ? (s.canonicalDisplayId ? <RefLink kind="report" id={s.canonicalDisplayId} /> : <a href={`#/archive/slot/${encodeURIComponent(s.slotKey)}`}>{s.claimants.length} input(s)</a>) : <span className="muted">—</span>}</td>
            <td>{s.securityIssues ? <Chip tone={s.openIssues ? 'bad' : 'muted'}>{s.securityIssues} ({s.openIssues} open)</Chip> : ''}</td><td>{s.updates.length || ''}</td></tr>)}
        </tbody></table>
        {!rows.length && <p className="muted">No slots match.</p>}
      </Card>
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}

function Day({ date, focus }: { date: string; focus?: string }) {
  const { data, error } = useLoad(() => api('range', { from: date, to: date }), [date]);
  const day = data?.days?.[0];
  return (
    <div className="page">
      <div className="page-h"><div><h1>{fmtDay(date)}</h1><p className="sub">Service date · {day?.slots.length ?? 0} scheduled slot(s)</p></div>
        <div className="actions"><a className="btn btn-ghost" href={`#/archive/day/${addDays(date, -1)}`}>← Previous day</a><a className="btn btn-ghost" href={`#/archive/calendar/${date.slice(0, 7)}`}>Calendar</a><a className="btn btn-ghost" href={`#/archive/day/${addDays(date, 1)}`}>Next day →</a></div></div>
      <ErrorBox error={error} />
      <div className="slotcards">
        {day?.slots.map((s: any) => (
          <Card key={s.slotKey} className={focus === s.slotKey ? 'focus' : ''} title={<>{SHIFT_LABEL[s.shiftType]} <span className="muted">{s.displayId}</span></>} actions={<Chip tone={slotTone(s.status)}>{SLOT_LABEL[s.status]}</Chip>}>
            <p className="small">Scheduled {localWall(s.startLocal)} → {localWall(s.endLocal)} (site time){s.dstNote ? ` · DST: ${s.dstNote.replace(/_/g, ' ')}` : ''}{s.overrideReason ? ` · Override: ${s.overrideReason}` : ''}</p>
            {s.status === 'pending' && <p className="muted">Not yet due — the end-of-shift checklist is due by the end of the shift (plus a short grace period).</p>}
            {s.status === 'missing' && <p className="alert alert-bad small">No end-of-shift checklist received. Updates never fill this slot.</p>}
            {s.status === 'duplicate_review' && <p className="alert alert-warn small">More than one checklist claims this shift. A manager must choose the canonical record (Exceptions → Review queue).</p>}
            <div className="small">
              {s.claimants.length > 0 && <div>Checklist(s) received: {s.canonicalDisplayId ? <RefLink kind="report" id={s.canonicalDisplayId} /> : <a href="#/exceptions/review">{s.claimants.length} under review</a>}</div>}
              {s.incompleteInspection && <div><Chip tone="warn">A check was marked Not checked</Chip> — received and counted; that inspection is incomplete.</div>}
              {s.securityIssues > 0 && <div>Security issues: {s.securityIssues} ({s.openIssues} open)</div>}
              {s.updates.length > 0 && <div>Updates / corrections: {s.updates.map((u: any) => <span key={u.id}><RefLink kind="report" id={u.displayId} /> </span>)}</div>}
            </div>
          </Card>))}
      </div>
    </div>
  );
}

function Search({ q }: { q: string }) {
  const { data, error } = useLoad(() => api('search', { q }), [q]);
  const exact = data && [...data.reports, ...data.exceptions, ...data.briefings].length === 1;
  if (exact) {
    if (data.reports[0]) navigate(`/report/${data.reports[0].display_id}`);
    else if (data.exceptions[0]) navigate(`/exception/${data.exceptions[0].display_id}`);
    else navigate(`/reports/${data.briefings[0].id}`);
  }
  return (
    <div className="page">
      <div className="page-h"><div><h1>Search “{q}”</h1></div></div>
      <ErrorBox error={error} />
      {data && <div className="grid-3">
        <Card title="Shift records">{data.reports.map((r: any) => <div key={r.id}><RefLink kind="report" id={r.display_id} /> <span className="muted small">{r.kind} · {r.status} · {fmt(r.submitted_at_utc)}</span></div>)}{!data.reports.length && <p className="muted">None</p>}</Card>
        <Card title="Exceptions">{data.exceptions.map((r: any) => <div key={r.id}><RefLink kind="exception" id={r.display_id} /> <span className="muted small">{r.title} · {r.status}</span></div>)}{!data.exceptions.length && <p className="muted">None</p>}</Card>
        <Card title="Briefings">{data.briefings.map((r: any) => <div key={r.id}><a href={`#/reports/${r.id}`}>{r.summary_id} rev {r.revision}</a></div>)}{!data.briefings.length && <p className="muted">None</p>}</Card>
      </div>}
    </div>
  );
}
