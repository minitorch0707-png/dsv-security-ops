import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Linkified } from '../components/Brief';
import { Chip } from '../components/ui';

type Source = { displayId: string; id: string; kind: 'report' | 'exception' | 'slot' };
type Answer = { answer: string; sources: Source[]; mode: 'ollama' | 'deterministic'; established: boolean; fallbackReason: string | null; considered: number; intent: string; range: { label: string } | null; context: unknown; model?: string | null };
type Turn = { q: string; a?: Answer; err?: string };

const EXAMPLES = ['What needs my attention right now?', "Which shifts didn't submit last weekend?", 'Has the lighting issue happened before?', 'What was done about it?', 'Compare this week with last week'];
const KEY = 'dsv-ask-conversation';

/** Free-text questions over the saved archive. Follow-ups keep the subject and dates of the previous answer. Read-only. */
export function Ask() {
  const [turns, setTurns] = useState<Turn[]>(() => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]'); } catch { return []; } });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { sessionStorage.setItem(KEY, JSON.stringify(turns.slice(-30))); end.current?.scrollIntoView?.({ block: 'end' }); }, [turns]);
  const lastCtx = [...turns].reverse().find((t) => t.a)?.a?.context ?? {};
  const send = async (text: string) => {
    const question = text.trim(); if (!question || busy) return;
    setQ(''); setBusy(true);
    setTurns((t) => [...t, { q: question }]);
    try { const a = await api<Answer>('ask', { question, context: lastCtx }); setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, a } : x))); }
    catch (e) { setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, err: (e as Error).message } : x))); }
    finally { setBusy(false); }
  };
  return (
    <div className="page ask-page">
      <div className="page-h">
        <div><h1>Ask</h1><p className="sub">Ask in your own words about any saved shift report. Counts and dates are calculated from the records; every answer links to its sources. Read-only.</p></div>
        <div className="actions">{turns.length > 0 && <button className="btn-ghost" onClick={() => setTurns([])}>New conversation</button>}</div>
      </div>
      <div className="chat" aria-live="polite">
        {turns.length === 0 && <div className="chat-empty"><p>Try:</p><div className="chips">{EXAMPLES.map((x) => <button key={x} className="btn-ghost" onClick={() => send(x)}>{x}</button>)}</div></div>}
        {turns.map((t, i) => {
          const kinds = new Map((t.a?.sources ?? []).map((s) => [s.displayId.toUpperCase(), { kind: s.kind, id: s.kind === 'report' ? s.displayId : s.id }]));
          return (
            <div key={i} className="turn">
              <div className="bubble q">{t.q}</div>
              {!t.a && !t.err && <div className="bubble a muted">Working it out from the records…</div>}
              {t.err && <div className="bubble a alert-bad">{t.err}</div>}
              {t.a && <div className={`bubble a ${t.a.established ? '' : 'unknown'}`}>
                <div className="answer">{t.a.answer.split('\n').map((l, j) => <div key={j} className={l.startsWith('  ') ? 'indent' : ''}><Linkified text={l} kinds={kinds} /></div>)}</div>
                <div className="small muted meta">
                  {t.a.established ? <Chip tone="ok">From the records</Chip> : <Chip tone="warn">Not established by the records</Chip>}{' '}
                  {t.a.mode === 'ollama' ? <Chip tone="info">Worded by local AI{t.a.model ? ` (${t.a.model})` : ''}</Chip> : <Chip tone="muted">Computed answer</Chip>}{' '}
                  {t.a.range ? `Dates: ${t.a.range.label}. ` : ''}{t.a.considered} record(s) in the archive.{t.a.fallbackReason && t.a.mode !== 'ollama' && !/switched off/.test(t.a.fallbackReason) ? ` ${t.a.fallbackReason}` : ''}
                </div>
                {t.a.sources.length > 0 && <div className="small sources">Sources: {t.a.sources.slice(0, 12).map((s) => <a key={s.kind + s.id} className="ref" href={s.kind === 'slot' ? `#/slot/${encodeURIComponent(s.id)}` : s.kind === 'exception' ? `#/exception/${encodeURIComponent(s.id)}` : `#/ref/${encodeURIComponent(s.displayId)}`}>{s.displayId}{s.kind === 'slot' ? ' (missing)' : ''}</a>)}{t.a.sources.length > 12 ? ` +${t.a.sources.length - 12} more` : ''}</div>}
              </div>}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(q); }}>
        <label className="sr-only" htmlFor="askq">Your question</label>
        <input id="askq" value={q} onChange={(e) => setQ(e.target.value)} placeholder={turns.length ? 'Ask a follow-up — e.g. “What was done about it?”' : 'e.g. “Which shifts didn’t submit last weekend?”'} maxLength={500} autoFocus />
        <button disabled={busy || !q.trim()}>{busy ? 'Working…' : 'Ask'}</button>
      </form>
    </div>
  );
}
