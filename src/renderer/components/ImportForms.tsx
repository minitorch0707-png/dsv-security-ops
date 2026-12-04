import { useState } from 'react';
import { api } from '../api';
import { Chip } from './ui';

export type ImportResult = { cancelled?: boolean; file: string; rows: number; ingested: number; duplicates: number; needsReview: number; conflicts: string[]; errors: { row: number; message: string }[]; unknownColumns: string[]; archiveRange: { from: string | null; to: string | null } };

/** The main manager action: pick the Excel file downloaded from Microsoft Forms and import it. Safe to repeat. */
export function ImportFormsButton({ onDone, primary = true }: { onDone?: (r: ImportResult) => void; primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ImportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { const r: ImportResult = await api('importFormsResponses'); if (!r.cancelled) { setRes(r); onDone?.(r); } }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div>
      <button className={primary ? '' : 'btn-ghost'} onClick={go} disabled={busy}>{busy ? 'Importing…' : 'Import Forms Responses'}</button>
      {err && <div className="alert alert-bad small" role="alert">{err}</div>}
      {res && (
        <div className="alert small" role="status" style={{ marginTop: 8 }}>
          <b>{res.file}</b>: {res.rows} row(s) read — <Chip tone="ok">{res.ingested} new</Chip> <Chip tone="muted">{res.duplicates} already imported</Chip> {res.needsReview > 0 && <Chip tone="warn">{res.needsReview} need review</Chip>} {res.errors.length > 0 && <Chip tone="bad">{res.errors.length} row problem(s)</Chip>}
          {res.conflicts.map((c, i) => <div key={i} className="muted">⚠ {c}</div>)}
          {res.errors.slice(0, 8).map((e, i) => <div key={i} className="muted">Row {e.row}: {e.message}</div>)}
          {res.unknownColumns.length > 0 && <div className="muted">Columns ignored (not in the supplied form): {res.unknownColumns.join(', ')}</div>}
          <div className="muted">A verbatim copy of the file was kept in the app's data folder. Importing the same file again changes nothing.</div>
        </div>
      )}
    </div>
  );
}
