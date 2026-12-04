/**
 * Several computers can be paired with the same form (for example the manager's and the security
 * supervisor's). Each one collects every form itself, so they all show the same records, briefings and
 * morning handover. Follow-up actions (acknowledge, assign, progress note, close, reopen) are done on one
 * computer, so they are shared through the form service: each action is sent there and the other
 * computers apply it, with the name of the person and the time it was done.
 *
 * Items are matched between computers by what does not depend on the computer: the problem's case
 * (e.g. "CCTV deficiency") plus the guard submission that first reported it (or the shift, for a
 * missing form).
 */
import { randomUUID } from 'node:crypto';
import { exceptionAction } from '../store/pipeline';
import { getJson, setJson } from '../store/state';
import type { Runtime } from './runtime';

export type ExceptionRef = { caseKey: string; submission: string | null; slot: string | null };
export type SharedAction = { ref: ExceptionRef; action: 'acknowledge' | 'assign' | 'progress' | 'resolve' | 'reopen'; actor: string; at: string; payload: { owner?: string; dueDate?: string; note?: string; evidence?: string }; from?: string };
type Row = Record<string, any>;

export function exceptionRef(rt: Runtime, exceptionId: string): ExceptionRef | null {
  const e = rt.db.prepare(`SELECT e.case_key, e.slot_key, i.response_id FROM exceptions e LEFT JOIN shift_reports r ON r.id = e.first_report_id
    LEFT JOIN intake_records i ON i.id = r.intake_id WHERE e.id = ?`).get(exceptionId) as Row | undefined;
  return e ? { caseKey: e.case_key, submission: e.response_id ?? null, slot: e.slot_key ?? null } : null;
}

export function findByRef(rt: Runtime, ref: ExceptionRef): string | null {
  const rows = rt.db.prepare(`SELECT e.id, e.slot_key, i.response_id FROM exceptions e LEFT JOIN shift_reports r ON r.id = e.first_report_id
    LEFT JOIN intake_records i ON i.id = r.intake_id WHERE e.case_key = ? ORDER BY e.first_seen_utc`).all(ref.caseKey) as Row[];
  const hit = ref.submission ? rows.find((x) => x.response_id === ref.submission) : rows.find((x) => (x.slot_key ?? null) === ref.slot && !x.response_id);
  return hit?.id ?? null;
}

const relayReady = (rt: Runtime) => rt.app.sync.source === 'relay' && !!rt.app.relay.baseUrl && !!rt.relayToken();

/** Called after an action is done on this computer. Queued even when offline; sent on the next sync. */
export function recordLocalAction(rt: Runtime, exceptionId: string, a: Omit<SharedAction, 'ref'>): void {
  if (!relayReady(rt)) return;
  const ref = exceptionRef(rt, exceptionId);
  if (!ref) return;
  const body: SharedAction = { ref, ...a, from: rt.app.relay.label ?? undefined };
  rt.db.prepare("INSERT INTO shared_actions (id, origin, body_json, state, created_at_utc, updated_at_utc) VALUES (?, 'local', ?, 'pending', ?, ?)").run(randomUUID(), JSON.stringify(body), a.at, a.at);
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export type ActionSyncResult = { sent: number; received: number; applied: number; waiting: number; error: string | null };

/** Sends this computer's actions and applies the other computers' actions. */
export async function syncActions(rt: Runtime, o: { now?: () => string; fetchFn?: Fetch } = {}): Promise<ActionSyncResult> {
  const out: ActionSyncResult = { sent: 0, received: 0, applied: 0, waiting: 0, error: null };
  if (!relayReady(rt)) return out;
  const now = o.now ?? (() => new Date().toISOString());
  const f = o.fetchFn ?? (fetch as unknown as Fetch);
  const base = rt.app.relay.baseUrl.replace(/\/+$/, '');
  const headers = { authorization: `Bearer ${rt.relayToken()}`, 'content-type': 'application/json' };
  try {
    for (const p of rt.db.prepare("SELECT id, body_json FROM shared_actions WHERE origin = 'local' AND state = 'pending' ORDER BY created_at_utc").all() as Row[]) {
      const r = await f(`${base}/api/actions`, { method: 'POST', headers, body: JSON.stringify({ id: p.id, action: JSON.parse(p.body_json) }), signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`sending a follow-up action failed (HTTP ${r.status})`);
      const j = await r.json();
      rt.db.prepare("UPDATE shared_actions SET state = 'sent', seq = ?, updated_at_utc = ? WHERE id = ?").run(j.seq ?? null, now(), p.id);
      out.sent++;
    }
    let after = getJson<number>(rt.db, 'worker_state', 'actions_cursor', 0);
    for (let page = 0; page < 20; page++) {
      const r = await f(`${base}/api/actions?after=${after}`, { headers, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`reading follow-up actions failed (HTTP ${r.status})`);
      const j = await r.json();
      for (const it of j.items as { seq: number; id: string; at: string; action: SharedAction }[]) {
        const known = rt.db.prepare('SELECT 1 FROM shared_actions WHERE id = ?').get(it.id);
        if (known) continue; // our own action coming back, or already received
        rt.db.prepare("INSERT INTO shared_actions (id, origin, seq, body_json, state, created_at_utc, updated_at_utc) VALUES (?, 'remote', ?, ?, 'waiting', ?, ?)").run(it.id, it.seq, JSON.stringify(it.action), now(), now());
        out.received++;
      }
      after = j.nextAfter ?? after;
      setJson(rt.db, 'worker_state', 'actions_cursor', after);
      if (!j.more) break;
    }
  } catch (e) { out.error = (e as Error).message; }
  applyWaiting(rt, now, out);
  return out;
}

/** Applies received actions whose item exists here (a form may still be on its way; it is retried, then given up after 14 days). */
function applyWaiting(rt: Runtime, now: () => string, out: ActionSyncResult) {
  for (const w of rt.db.prepare("SELECT id, body_json, created_at_utc FROM shared_actions WHERE origin = 'remote' AND state = 'waiting' ORDER BY seq").all() as Row[]) {
    const a = JSON.parse(w.body_json) as SharedAction;
    const exId = findByRef(rt, a.ref);
    if (!exId) {
      if (Date.parse(now()) - Date.parse(w.created_at_utc) > 14 * 86_400_000) rt.db.prepare("UPDATE shared_actions SET state = 'skipped', detail = 'item never arrived on this computer', updated_at_utc = ? WHERE id = ?").run(now(), w.id);
      else out.waiting++;
      continue;
    }
    try {
      exceptionAction(rt.db, exId, a.action, a.actor, a.payload, () => a.at);
      rt.db.prepare("UPDATE shared_actions SET state = 'applied', updated_at_utc = ? WHERE id = ?").run(now(), w.id);
      out.applied++;
    } catch (e) {
      // e.g. it was already closed here: keep the record, nothing to change
      rt.db.prepare("UPDATE shared_actions SET state = 'skipped', detail = ?, updated_at_utc = ? WHERE id = ?").run((e as Error).message.slice(0, 200), now(), w.id);
    }
  }
}
