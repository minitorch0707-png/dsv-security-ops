import { useEffect, useState } from 'react';
import { api } from '../api';
import { RecordView } from './Record';
import { Archive } from './Archive';
import { Exceptions } from './Exceptions';

/** Opens whatever a display ID points to: the original record, the issue, or — for a missing shift — the schedule slot. */
export function Ref({ id }: { id: string }) {
  const [r, setR] = useState<{ kind: string; id: string } | null>(null);
  useEffect(() => { setR(null); api('resolveRef', { id }).then(setR).catch(() => setR({ kind: 'none', id })); }, [id]);
  if (!r) return <div className="loading">Opening {id}…</div>;
  if (r.kind === 'report') return <RecordView id={r.id} />;
  if (r.kind === 'exception') return <Exceptions focus={r.id} />;
  if (r.kind === 'slot') return <Archive view="slot" arg={r.id} />;
  return <div className="page"><div className="alert alert-warn">{id} is not in the saved records.</div></div>;
}
