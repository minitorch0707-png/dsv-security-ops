import { useState } from 'react';
import { api } from '../api';
import { useLoad } from './ui';

/** The guard form QR with the three actions: Open form, Copy link, Print QR. Shown as soon as the hosted form is set up. */
export function FormQr({ refreshKey, size = 170 }: { refreshKey?: unknown; size?: number }) {
  const { data } = useLoad(() => api('qr'), [refreshKey]);
  const [msg, setMsg] = useState<string | null>(null);
  if (!data?.url) return <p className="muted">No form yet — set up the hosted form in Setup.</p>;
  const act = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); setMsg(r?.saved === null ? 'Cancelled' : ok + (r?.saved ? ` ${r.saved}` : '')); } catch (e) { setMsg((e as Error).message); } };
  return (
    <div className="qrbox">
      <img src={data.qr} alt="QR code for the guard form" style={{ width: size, height: size }} />
      <div>
        <div className="mono" style={{ wordBreak: 'break-all' }}>{data.url}</div>
        <div className="actions" style={{ margin: '8px 0', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => act(() => api('openForm'), 'Opened in your browser')}>Open form</button>
          <button className="btn-ghost" onClick={() => act(() => api('copyText', { text: data.url }), 'Link copied')}>Copy link</button>
          <button className="btn-ghost" onClick={() => act(() => api('signagePdf'), 'Saved print-ready sign:')}>Print QR</button>
        </div>
        {msg && <div className="small" role="status">{msg}</div>}
      </div>
    </div>
  );
}
