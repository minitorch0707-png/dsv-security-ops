/**
 * Briefing emails. The app queues an email whenever the briefing changes because a form came in (or a
 * daily / weekly final is published) and sends it through the form service (relay /api/mail), which
 * holds the email provider key and only mails allow-listed recipients. The app holds no mail password,
 * and nothing is sent from anyone's personal mailbox.
 *
 * Off by default. While off, nothing is queued or sent; the Setup screen shows what would be sent.
 */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { getLive } from '../store/live';
import type { Runtime } from './runtime';

export type EmailWhen = 'each_form' | 'daily' | 'weekly';
export type EmailConfig = { enabled: boolean; to: string; when: EmailWhen };
export const DEFAULT_EMAIL: EmailConfig = { enabled: false, to: '', when: 'each_form' };
export const EMAIL_WHEN_LABEL: Record<EmailWhen, string> = {
  each_form: 'After every form (today\'s briefing), plus the final weekly',
  daily: 'Once a day (yesterday\'s briefing), plus the final weekly',
  weekly: 'Only the final weekly briefing',
};

const MAX_ATTEMPTS = 6;
export const recipients = (to: string) => to.split(/[;,\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
export const emailConfig = (rt: Runtime): EmailConfig => ({ ...DEFAULT_EMAIL, ...(rt.app.email ?? {}) });

type Payload = { subject: string; html: string; text: string; to: string[]; pdfName: string | null };

const textOf = (html: string) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<(br|\/p|\/div|\/h\d|\/tr|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();

function enqueue(rt: Runtime, key: string, p: Payload, now: string): boolean {
  const r = rt.db.prepare(`INSERT OR IGNORE INTO notification_outbox (id, notification_key, exception_id, channel, payload_json, state, attempts, created_at_utc, updated_at_utc)
    VALUES (?, ?, NULL, 'email', ?, 'queued', 0, ?, ?)`).run(randomUUID(), key, JSON.stringify(p), now, now);
  return Number(r.changes) > 0;
}

/** Called once per cycle with what changed. Returns how many emails were queued (0 while email is off). */
export function queueBriefingEmails(rt: Runtime, o: { now: string; newForms: number; liveRebuilt: string[]; published: { cadence: 'weekly' | 'daily'; summaryId: string; html: string }[] }): number {
  const c = emailConfig(rt);
  const to = recipients(c.to);
  if (!c.enabled || !to.length) return 0;
  const site = rt.site.displayName;
  let n = 0;
  if (c.when === 'each_form' && o.newForms > 0 && o.liveRebuilt.includes('daily')) {
    const live = getLive(rt.db, 'daily');
    const latest = rt.db.prepare('SELECT id, display_id FROM shift_reports ORDER BY received_at_utc DESC, id DESC LIMIT 1').get() as { id: string; display_id: string } | undefined;
    if (live && latest) {
      const day = DateTime.fromISO(live.periodStart).toFormat('ccc d LLL yyyy');
      n += +enqueue(rt, `email:form:${latest.id}`, { to, subject: `${site} security briefing — ${day} (updated: new form ${latest.display_id})`, html: live.html, text: textOf(live.html), pdfName: `${site} briefing ${live.periodStart}.pdf` }, o.now);
    }
  }
  for (const p of o.published) {
    if (p.cadence === 'daily' && c.when !== 'daily') continue;
    const label = p.cadence === 'weekly' ? 'Final weekly security briefing' : 'Daily security briefing';
    n += +enqueue(rt, `email:pub:${p.summaryId}`, { to, subject: `${site} — ${label} ${p.summaryId}`, html: p.html, text: textOf(p.html), pdfName: `${p.summaryId}.pdf` }, o.now);
  }
  return n;
}

export type MailFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/** Sends queued emails through the form service. Never runs while email is off. */
export async function sendQueuedEmails(rt: Runtime, o: { now?: () => string; fetchFn?: MailFetch } = {}): Promise<{ sent: number; failed: number; skipped: string | null }> {
  const now = o.now ?? (() => new Date().toISOString());
  const c = emailConfig(rt);
  if (!c.enabled) return { sent: 0, failed: 0, skipped: 'email is off' };
  const base = (rt.app.relay.baseUrl ?? '').replace(/\/+$/, '');
  const token = rt.relayToken();
  if (!base || !token) return { sent: 0, failed: 0, skipped: 'form service not connected' };
  const f = o.fetchFn ?? (fetch as unknown as MailFetch);
  const due = rt.db.prepare("SELECT * FROM notification_outbox WHERE channel = 'email' AND state IN ('queued','failed') AND attempts < ? AND (next_attempt_utc IS NULL OR next_attempt_utc <= ?) ORDER BY created_at_utc LIMIT 10").all(MAX_ATTEMPTS, now()) as any[];
  let sent = 0, failed = 0;
  for (const row of due) {
    const p = JSON.parse(row.payload_json) as Payload;
    const attempts = Number(row.attempts) + 1;
    try {
      const attachments: { filename: string; contentBase64: string }[] = [];
      if (rt.pdf && p.pdfName) { try { attachments.push({ filename: p.pdfName, contentBase64: (await rt.pdf(p.html)).toString('base64') }); } catch { /* the email body still carries the briefing */ } }
      const r = await f(`${base}/api/mail`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ to: p.to, subject: p.subject, html: p.html, text: p.text, attachments, idempotencyKey: row.notification_key }), signal: AbortSignal.timeout(30_000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail ?? j.error ?? `HTTP ${r.status}`);
      rt.db.prepare("UPDATE notification_outbox SET state = 'delivered', attempts = ?, last_error = NULL, updated_at_utc = ? WHERE id = ?").run(attempts, now(), row.id);
      sent++;
    } catch (e) {
      const next = new Date(Date.parse(now()) + Math.min(60, 2 ** attempts) * 60_000).toISOString();
      rt.db.prepare("UPDATE notification_outbox SET state = 'failed', attempts = ?, last_error = ?, next_attempt_utc = ?, updated_at_utc = ? WHERE id = ?").run(attempts, String((e as Error).message).slice(0, 300), next, now(), row.id);
      failed++;
    }
  }
  return { sent, failed, skipped: null };
}

/** What Setup shows: settings, the last emails and their state. */
export function emailStatus(rt: Runtime) {
  return {
    config: emailConfig(rt),
    whenOptions: EMAIL_WHEN_LABEL,
    recent: rt.db.prepare("SELECT notification_key, state, attempts, last_error, created_at_utc, updated_at_utc, json_extract(payload_json, '$.subject') subject FROM notification_outbox WHERE channel = 'email' ORDER BY created_at_utc DESC LIMIT 10").all(),
  };
}
