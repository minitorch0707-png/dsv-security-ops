import { Fragment, type ReactNode } from 'react';
import { BRIEF_LABEL, COVERAGE_LABEL } from '../../core/labels';

/** Turns record IDs in text into links that open the record (or the missing shift, or the issue). */
export function Linkified({ text, kinds }: { text: string; kinds?: Map<string, { kind: string; id: string }> }) {
  const parts = text.split(/(\[?DSV-[A-Z]+-(?:EX-)?\d{8}-\d{2,3}(?:-U\d+|-C\d+)?\]?)/gi);
  return <>{parts.map((p, i) => {
    const m = /^\[?(DSV-[A-Z0-9-]+?)\]?$/i.exec(p);
    if (!m || !/\d{8}/.test(p)) return <Fragment key={i}>{p}</Fragment>;
    const id = m[1].toUpperCase();
    const k = kinds?.get(id);
    const href = k?.kind === 'slot' ? `#/slot/${encodeURIComponent(k.id)}` : k?.kind === 'exception' ? `#/exception/${encodeURIComponent(k.id)}` : `#/ref/${encodeURIComponent(id)}`;
    return <a key={i} className="ref" href={href} title={k?.kind === 'slot' ? 'Missing shift — open the schedule' : k?.kind === 'exception' ? 'Open the issue' : 'Open the original record'}>{id}</a>;
  })}</>;
}

type Hl = { id: string; text: string; refs: string[]; label?: string; key?: string };
export function BriefBullets({ highlights }: { highlights: Hl[] }) {
  return (
    <div className="brief-box" aria-label="One-minute briefing">
      {highlights.map((h) => (
        <div key={h.id} className={`brief-line brief-${h.key ?? 'x'}`}>
          <div className="brief-label">{h.label ?? (h.key ? BRIEF_LABEL[h.key as keyof typeof BRIEF_LABEL] : '')}</div>
          <div className="brief-text"><Linkified text={h.text} />
            {h.refs.filter((r) => !h.text.toUpperCase().includes(r.toUpperCase())).length > 0 && <span className="brief-refs"> Sources: {h.refs.filter((r) => !h.text.toUpperCase().includes(r.toUpperCase())).slice(0, 4).map((r, i) => <Fragment key={r}>{i ? ', ' : ''}<Linkified text={r} /></Fragment>)}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

export type Cov = { expected: number; submitted: number; onTime: number; late: number; missing: number; review: number; due: number };
export function CoverageRow({ c }: { c: Cov }) {
  const tile = (v: number, label: string, tone?: string): ReactNode => <div className={`kpi ${tone ? 'kpi-' + tone : ''}`}><b>{v}</b><span>{label}</span></div>;
  return (
    <div className="kpis kpis-7" aria-label="Coverage at a glance">
      {tile(c.expected, COVERAGE_LABEL.expected)}
      {tile(c.submitted, COVERAGE_LABEL.submitted, 'ok')}
      {tile(c.missing, COVERAGE_LABEL.missing, c.missing ? 'bad' : undefined)}
      {tile(c.late, COVERAGE_LABEL.late, c.late ? 'warn' : undefined)}
      {tile(c.review, COVERAGE_LABEL.review, c.review ? 'warn' : undefined)}
      {tile(c.due, COVERAGE_LABEL.due)}
    </div>
  );
}
