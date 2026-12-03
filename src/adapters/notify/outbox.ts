import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../../store/db';
import { audit } from '../../store/pipeline';

type Row = Record<string, any>;

/**
 * Notification outbox. Each notification has a unique key (e.g. alert|<exceptionId>|urgent),
 * so replays and repeated runs never enqueue a second message for the same event/rule.
 *
 * Delivery outcomes are explicit: delivered, failed (retried with backoff), or UNCERTAIN —
 * a timeout after the request may have reached the destination. Uncertain items are NOT
 * retried blindly; an operator reconciles them (mark delivered, or retry).
 *
 * Production urgent alerts are sent cloud-side by Power Automate (independent of this
 * desktop/worker); those appear here as `delivered_by_flow` / `failed` from the Intake list.
 */
export type SinkResult = { outcome: 'delivered' | 'failed' | 'uncertain'; detail?: string };
export interface NotificationSink {
  readonly channel: string;
  send(payload: Record<string, unknown>, notificationKey: string): Promise<SinkResult>;
}

/** Privacy-conscious message text: category, severity, IDs, time, restricted link. No raw notes. */
export function alertText(p: Record<string, any>, linkBase: string): string {
  return [
    `[${String(p.severity ?? '').toUpperCase()}] ${String(p.category ?? 'exception').replace(/_/g, ' ')} — site ${p.siteId}`,
    `Source: ${p.sourceReportId}${p.assignmentPending ? ' (shift assignment pending)' : ''} · Exception ${p.exceptionDisplayId}`,
    `Reported: ${p.observedOrReportedUtc}`,
    `Open the restricted record: ${linkBase}${encodeURIComponent(p.exceptionDisplayId ?? '')}`,
  ].join('\n');
}

/** Demo "Teams channel": appends to a local JSONL file so the demo is observable without a tenant. */
export class DemoChannelSink implements NotificationSink {
  readonly channel = 'demo_channel';
  constructor(private file: string, private mode: () => 'ok' | 'fail' | 'timeout' = () => 'ok', private linkBase = 'dsvops://exception/') {}
  async send(payload: Record<string, unknown>, key: string): Promise<SinkResult> {
    const m = this.mode();
    if (m === 'fail') return { outcome: 'failed', detail: 'Simulated channel failure (demo)' };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), key, text: alertText(payload, this.linkBase), payload }) + '\n');
    if (m === 'timeout') return { outcome: 'uncertain', detail: 'Simulated timeout after send (demo) — delivery may have succeeded' };
    return { outcome: 'delivered' };
  }
}

/**
 * Posts to a tenant-approved Power Automate "When an HTTP request is received" flow that
 * relays to a membership-restricted Teams standard channel. Off unless explicitly configured.
 */
export class FlowWebhookSink implements NotificationSink {
  readonly channel = 'teams_flow_webhook';
  constructor(private url: string, private linkBase: string, private timeoutMs = 15000) {}
  async send(payload: Record<string, unknown>, key: string): Promise<SinkResult> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-notification-key': key }, body: JSON.stringify({ key, text: alertText(payload, this.linkBase), ...payload }), signal: ac.signal });
      if (res.ok) return { outcome: 'delivered' };
      return { outcome: res.status >= 500 ? 'uncertain' : 'failed', detail: `HTTP ${res.status}` };
    } catch (e) {
      return (e as Error).name === 'AbortError' ? { outcome: 'uncertain', detail: 'timeout' } : { outcome: 'failed', detail: (e as Error).message };
    } finally {
      clearTimeout(t);
    }
  }
}

const BACKOFF_MIN = [1, 5, 15, 60];
export const MAX_ATTEMPTS = 5;

export async function dispatchOutbox(db: DB, sink: NotificationSink | null, nowIso: () => string = () => new Date().toISOString()): Promise<{ delivered: number; failed: number; uncertain: number; skipped: number }> {
  const stats = { delivered: 0, failed: 0, uncertain: 0, skipped: 0 };
  const due = db.prepare("SELECT * FROM notification_outbox WHERE channel = 'primary' AND state IN ('queued','failed') AND attempts < ? AND (next_attempt_utc IS NULL OR next_attempt_utc <= ?) ORDER BY created_at_utc").all(MAX_ATTEMPTS, nowIso()) as Row[];
  for (const n of due) {
    const t = nowIso();
    if (!sink) {
      db.prepare("UPDATE notification_outbox SET state = 'failed', last_error = 'No delivery channel configured', updated_at_utc = ? WHERE id = ?").run(t, n.id);
      stats.skipped++;
      continue;
    }
    // Claim (state=sending) before the network call so a parallel dispatcher cannot double-send.
    const claimed = db.prepare("UPDATE notification_outbox SET state = 'sending', attempts = attempts + 1, updated_at_utc = ? WHERE id = ? AND state IN ('queued','failed')").run(t, n.id);
    if (Number(claimed.changes) === 0) continue;
    const r = await sink.send(JSON.parse(n.payload_json), n.notification_key);
    const t2 = nowIso();
    if (r.outcome === 'delivered') {
      db.prepare("UPDATE notification_outbox SET state = 'delivered', last_error = NULL, updated_at_utc = ? WHERE id = ?").run(t2, n.id);
      stats.delivered++;
    } else if (r.outcome === 'uncertain') {
      db.prepare("UPDATE notification_outbox SET state = 'uncertain', last_error = ?, updated_at_utc = ? WHERE id = ?").run(r.detail ?? 'uncertain', t2, n.id);
      stats.uncertain++;
    } else {
      const next = new Date(Date.parse(t2) + 60_000 * BACKOFF_MIN[Math.min(n.attempts, BACKOFF_MIN.length - 1)]).toISOString();
      db.prepare("UPDATE notification_outbox SET state = 'failed', last_error = ?, next_attempt_utc = ?, updated_at_utc = ? WHERE id = ?").run(r.detail ?? 'failed', next, t2, n.id);
      stats.failed++;
    }
    audit(db, t2, `system:outbox:${sink.channel}`, `notification_${r.outcome}`, 'notification', n.notification_key, { detail: r.detail });
  }
  return stats;
}

/** Operator reconciliation of an uncertain or exhausted notification. */
export function reconcileNotification(db: DB, id: string, decision: 'mark_delivered' | 'retry', actor: string, note: string) {
  const t = new Date().toISOString();
  const n = db.prepare('SELECT * FROM notification_outbox WHERE id = ?').get(id) as Row | undefined;
  if (!n) throw new Error('Notification not found');
  if (decision === 'mark_delivered') db.prepare("UPDATE notification_outbox SET state = 'delivered', last_error = ?, updated_at_utc = ? WHERE id = ?").run(`Reconciled by ${actor}: ${note}`, t, id);
  else db.prepare("UPDATE notification_outbox SET state = 'queued', attempts = 0, next_attempt_utc = NULL, last_error = ?, updated_at_utc = ? WHERE id = ?").run(`Retry requested by ${actor}: ${note}`, t, id);
  audit(db, t, actor, `notification_reconciled_${decision}`, 'notification', n.notification_key, { note });
}

/** Approved reminder for an urgent exception left unacknowledged (one reminder per case). */
export function enqueueAckReminders(db: DB, reminderMinutes: number, nowIso: string): number {
  if (!reminderMinutes) return 0;
  const cutoff = new Date(Date.parse(nowIso) - reminderMinutes * 60_000).toISOString();
  const rows = db.prepare("SELECT * FROM exceptions WHERE urgent = 1 AND status = 'open' AND acknowledged_at_utc IS NULL AND first_seen_utc <= ? AND created_at_utc <= ?").all(cutoff, cutoff) as Row[];
  let n = 0;
  for (const e of rows) {
    const r = db.prepare("INSERT OR IGNORE INTO notification_outbox (id, notification_key, exception_id, channel, payload_json, state, created_at_utc, updated_at_utc) VALUES (lower(hex(randomblob(16))), ?, ?, 'primary', ?, 'queued', ?, ?)")
      .run(`reminder|${e.id}|ack`, e.id, JSON.stringify({ kind: 'ack_reminder', exceptionId: e.id, exceptionDisplayId: e.display_id, category: e.category, severity: e.severity, sourceReportId: e.first_report_id ? '(see record)' : e.slot_key, siteId: e.case_key.split('|')[0], observedOrReportedUtc: e.first_seen_utc }), nowIso, nowIso);
    n += Number(r.changes);
  }
  return n;
}
