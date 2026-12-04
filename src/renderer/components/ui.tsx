import { logoDataUri, LOGO_ASPECT } from '../../core/brand';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { navigate } from '../api';

export const SLOT_LABEL: Record<string, string> = {
  pending: 'Still due', missing: 'Missing', complete_on_time: 'On time', complete_late: 'Late', received_validation_issue: 'Under review',
  duplicate_review: 'Under review (duplicate)', cancelled: 'Cancelled',
};
export const SHIFT_LABEL: Record<string, string> = { weekday_morning: 'Weekday morning', weekday_afternoon: 'Weekday afternoon', weekday_overnight: 'Weekday overnight', weekend_day: 'Weekend day', weekend_overnight: 'Weekend overnight' };
export const CHECK_STATUS_LABEL: Record<string, string> = { good: 'Good', issue_found: 'Issue found', not_applicable: 'Not applicable', not_checked: 'Not checked' };

/** Status chips always carry text; colour is secondary. */
export function Chip({ tone, children, title }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted' | 'urgent'; children: ReactNode; title?: string }) {
  return <span className={`chip chip-${tone}`} title={title}>{children}</span>;
}
export const slotTone = (s: string) => (({ complete_on_time: 'ok', complete_late: 'warn', missing: 'bad', received_validation_issue: 'warn', duplicate_review: 'warn', pending: 'muted', cancelled: 'muted' } as const)[s as 'pending'] ?? 'info');
export const sevTone = (s: string) => (({ urgent: 'urgent', high: 'bad', medium: 'warn', low: 'info' } as const)[s as 'low'] ?? 'info');
export const checkTone = (s: string | null) => (({ good: 'ok', issue_found: 'bad', not_applicable: 'muted', not_checked: 'warn' } as const)[s as 'good'] ?? 'muted');

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && <header className="card-h"><h2>{title}</h2><div className="card-actions">{actions}</div></header>}
      <div className="card-b">{children}</div>
    </section>
  );
}

export function Kpi({ value, label, tone }: { value: ReactNode; label: string; tone?: string }) {
  return <div className={`kpi ${tone ? 'kpi-' + tone : ''}`}><b>{value}</b><span>{label}</span></div>;
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    fn().then((d) => { if (live) { setData(d); setError(null); } }).catch((e) => live && setError(e.message)).finally(() => live && setLoading(false));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, loading, reload: () => setN((x) => x + 1) };
}

export function ErrorBox({ error }: { error: string | null }) { return error ? <div className="alert alert-bad" role="alert">{error}</div> : null; }

export function RefLink({ kind, id, children }: { kind: 'report' | 'exception' | 'slot' | 'briefing'; id: string; children?: ReactNode }) {
  return <a href={`#/${kind}/${encodeURIComponent(id)}`} className="ref">{children ?? id}</a>;
}

/** Renders stored briefing/record HTML in a script-less sandboxed frame and routes its in-app links. */
export function HtmlFrame({ html, title, height = 1100 }: { html: string; title: string; height?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const f = ref.current;
    if (!f) return;
    const onLoad = () => {
      const doc = f.contentDocument;
      if (!doc) return;
      doc.addEventListener('click', (e) => {
        const a = (e.target as HTMLElement).closest('a');
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute('href') ?? '';
        if (href.startsWith('#/')) navigate(href.slice(1));
      });
    };
    f.addEventListener('load', onLoad);
    return () => f.removeEventListener('load', onLoad);
  }, [html]);
  return <iframe ref={ref} className="htmlframe" title={title} sandbox="allow-same-origin" srcDoc={html} style={{ height }} />;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="card-h"><h2>{title}</h2><button className="btn-ghost" onClick={onClose} aria-label="Close">✕</button></header>
        <div className="card-b">{children}</div>
      </div>
    </div>
  );
}

export function Toast({ msg, onDone }: { msg: string | null; onDone: () => void }) {
  useEffect(() => { if (msg) { const t = setTimeout(onDone, 5000); return () => clearTimeout(t); } }, [msg, onDone]);
  return msg ? <div className="toast" role="status">{msg}</div> : null;
}

export function BrandMark({ width = 110 }: { width?: number }) {
  const h = width / LOGO_ASPECT;
  // Official clear space = one logo height on every side.
  return <img src={logoDataUri('white')} alt="DSV" style={{ width, height: h, padding: h, boxSizing: 'content-box', display: 'block' }} />;
}
