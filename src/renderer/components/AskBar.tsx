import { useState } from 'react';
import { api } from '../api';
import { Chip } from './ui';

type Answer = { answer: string; sources: { displayId: string; id: string }[]; mode: 'ollama' | 'deterministic'; established: boolean; fallbackReason: string | null; considered: number };

/** Read-only question box grounded in the saved shift records. Source IDs link to the original record. */
export function AskBar() {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState<Answer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); if (!q.trim()) return;
    setBusy(true); setErr(null);
    try { setA(await api('ask', { question: q })); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="askbar">
      <form onSubmit={go} style={{ display: 'flex', gap: 8 }}>
        <input aria-label="Ask about reports" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about reports — e.g. “Which checks had issues this week?”" maxLength={500} />
        <button disabled={busy || !q.trim()}>{busy ? 'Searching…' : 'Ask'}</button>
      </form>
      {err && <div className="alert alert-bad small" role="alert">{err}</div>}
      {a && <div className="ask-answer" role="status">
        <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0' }}>{a.answer}</p>
        <p className="small muted">
          <Chip tone={a.mode === 'ollama' ? 'ok' : 'muted'}>{a.mode === 'ollama' ? 'local AI wording' : 'records only'}</Chip>{' '}
          {a.established ? 'Based on' : 'Not established by'} the saved records ({a.considered} searched). Read-only.
          {a.fallbackReason && <> {a.fallbackReason}</>}
        </p>
        {a.sources.length > 0 && <p className="small">Sources: {a.sources.map((s) => <a key={s.id} className="ref" style={{ marginRight: 8 }} href={`#/report/${encodeURIComponent(s.id)}`}>{s.displayId}</a>)}</p>}
      </div>}
    </div>
  );
}
