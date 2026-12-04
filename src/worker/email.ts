/**
 * Briefing emails. The app queues an email whenever the briefing changes because a form came in (or a
 * daily / weekly final is published) and sends it through the form service (relay /api/mail), which
 * holds the email provider key and only mails allow-listed recipients. The app holds no mail password,
 * and nothing is sent from anyone's personal mailbox.
 *
 * Off by default. While off, nothing is queued or sent.
 */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { getLive } from '../store/live';
import { detailsByCheck } from '../store/handover';
import { SHIFT_TYPES } from '../core/form-schema';
import { esc, fmtLocal } from '../core/render';
import type { Runtime } from './runtime';

/**
 * to: you (deficiency alerts, weekly summary). supervisorTo: the day supervisor (morning handover; falls back to `to`).
 * enabledAtUtc: alerts are only sent for problems reported after email was turned on (no flood of old ones).
 */
export type EmailConfig = { enabled: boolean; to: string; supervisorTo: string; alerts: boolean; morning: boolean; weekly: boolean; everyForm: boolean; enabledAtUtc?: string | null };
export const DEFAULT_EMAIL: EmailConfig = { enabled: false, to: '', supervisorTo: '', alerts: true, morning: true, weekly: true, everyForm: false, enabledAtUtc: null };
export const EMAIL_KINDS = {
  alerts: 'Deficiency alert — as soon as a guard reports a problem (marked URGENT when it is)',
  morning: 'Morning handover — at the handover time, what happened on the previous shifts (to the supervisor)',
  weekly: 'Weekly executive summary — when the final weekly briefing is saved',
  everyForm: 'Today\'s briefing after every form (can be a lot of email)',
} as const;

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
export function queueBriefingEmails(rt: Runtime, o: { now: string; newForms: number; liveRebuilt: string[]; published: { cadence: 'weekly' | 'daily'; summaryId: string; html: string }[]; handover?: { date: string; html: string; counts: { deficiencies: number; urgent: number; missing: number } } | null }): number {
  const c = emailConfig(rt);
  const to = recipients(c.to);
  const sup = recipients(c.supervisorTo).length ? recipients(c.supervisorTo) : to;
  if (!c.enabled || (!to.length && !sup.length)) return 0;
  const site = rt.site.displayName;
  let n = 0;
  if (c.alerts && to.length) {
    const fresh = rt.db.prepare(`SELECT e.*, r.display_id report, r.normalized_json nj, r.shift_type, r.shift_start_date, i.responder_name guard, i.response_id FROM exceptions e
      LEFT JOIN shift_reports r ON r.id = e.first_report_id LEFT JOIN intake_records i ON i.id = r.intake_id
      WHERE e.kind = 'security' AND e.first_seen_utc >= ? AND NOT EXISTS (SELECT 1 FROM notification_outbox n WHERE n.notification_key = 'email:alert:' || coalesce(i.response_id, e.id) || ':' || e.case_key) ORDER BY e.first_seen_utc LIMIT 20`).all(c.enabledAtUtc ?? o.now) as any[];
    // Same key on every paired computer, so the form service sends each alert only once.
    for (const e of fresh) n += +enqueue(rt, `email:alert:${e.response_id ?? e.id}:${e.case_key}`, alertMail(rt, e, to), o.now);
  }
  if (c.morning && o.handover && sup.length) {
    const h = o.handover, cn = h.counts;
    const tag = cn.urgent ? `${cn.urgent} URGENT` : cn.deficiencies ? `${cn.deficiencies} deficienc${cn.deficiencies === 1 ? 'y' : 'ies'}` : 'no deficiencies';
    n += +enqueue(rt, `email:handover:${h.date}`, { to: sup, subject: `${site} morning handover — ${DateTime.fromISO(h.date).toFormat('ccc d LLL')} (${tag}${cn.missing ? `, ${cn.missing} missing form(s)` : ''})`, html: h.html, text: textOf(h.html), pdfName: `Morning handover ${h.date}.pdf` }, o.now);
  }
  if (c.everyForm && to.length && o.newForms > 0 && o.liveRebuilt.includes('daily')) {
    const live = getLive(rt.db, 'daily');
    const latest = rt.db.prepare('SELECT i.response_id id, r.display_id FROM shift_reports r JOIN intake_records i ON i.id = r.intake_id ORDER BY r.received_at_utc DESC, r.id DESC LIMIT 1').get() as { id: string; display_id: string } | undefined;
    if (live && latest) {
      const day = DateTime.fromISO(live.periodStart).toFormat('ccc d LLL yyyy');
      n += +enqueue(rt, `email:form:${latest.id}`, { to, subject: `${site} security briefing — ${day} (updated: new form ${latest.display_id})`, html: live.html, text: textOf(live.html), pdfName: `${site} briefing ${live.periodStart}.pdf` }, o.now);
    }
  }
  for (const p of o.published) {
    if (p.cadence !== 'weekly' || !c.weekly || !to.length) continue;
    n += +enqueue(rt, `email:pub:${p.summaryId}`, { to, subject: `${site} — weekly executive summary ${p.summaryId}`, html: p.html, text: textOf(p.html), pdfName: `${p.summaryId}.pdf` }, o.now);
  }
  return n;
}

function alertMail(rt: Runtime, e: any, to: string[]): Payload {
  const z = rt.site.timeZone;
  const n = e.nj ? JSON.parse(e.nj) : null;
  const words = e.check_key && n ? detailsByCheck(n.discrepancy?.details)[e.check_key] : null;
  const rows: [string, string | null][] = [
    ['Problem', e.title], ['Guard\'s words', words ? `“${words}”` : null], ['Reported', fmtLocal(e.first_seen_utc, z, 'ccc LLL d, HH:mm')],
    ['Shift', e.shift_start_date ? `${SHIFT_TYPES.find((s) => s.code === e.shift_type)?.label ?? ''} starting ${e.shift_start_date}` : null], ['Guard', e.guard ?? null],
    ['Done so far', n?.discrepancy?.immediateAction ?? null], ['Supervisor told', n?.discrepancy?.managementNotified ?? null], ['Form', e.report ?? null], ['Follow-up item', e.display_id],
  ];
  const html = `<!DOCTYPE html><html><body style="font:14px/1.45 Segoe UI,Helvetica,Arial,sans-serif;color:#111">
<p style="font-weight:800;color:${e.urgent ? '#a40000' : '#002664'}">${e.urgent ? 'URGENT — ' : ''}Deficiency reported at ${esc(rt.site.displayName)}</p>
<table style="border-collapse:collapse">${rows.filter((r) => r[1]).map(([k, v]) => `<tr><td style="padding:3px 10px 3px 0;color:#555;vertical-align:top">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join('')}</table>
<p style="color:#555">It is on the follow-up list in DSV Security Operations (Issues). Close it there with what was done, so the follow-up log shows the loop was closed.</p></body></html>`;
  return { to, subject: `${e.urgent ? 'URGENT: ' : ''}${e.title} — ${rt.site.displayName}`, html, text: textOf(html), pdfName: null };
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
    kinds: EMAIL_KINDS,
    recent: rt.db.prepare("SELECT notification_key, state, attempts, last_error, created_at_utc, updated_at_utc, json_extract(payload_json, '$.subject') subject FROM notification_outbox WHERE channel = 'email' ORDER BY created_at_utc DESC LIMIT 10").all(),
  };
}
