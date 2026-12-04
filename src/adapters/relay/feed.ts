/**
 * Client for the owner-run hosted form relay (see relay/). Pulls new submissions through the
 * authenticated feed. The submission time is the relay's receipt time, never guard-supplied.
 */
import { FORM_SCHEMA_VERSION } from '../../core/form-schema';
import type { IntakeEnvelope } from '../../core/types';

export type FeedFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

export class FeedError extends Error {
  constructor(public kind: 'not_configured' | 'unreachable' | 'unauthorized' | 'not_a_relay' | 'server', message: string) { super(message); }
}

export const normalizeBaseUrl = (u: string) => u.trim().replace(/\/+$/, '').replace(/\/f$/, '');

export function checkBaseUrl(u: string): string {
  let url: URL;
  try { url = new URL(normalizeBaseUrl(u)); } catch { throw new Error('That is not a web address. It should look like https://your-form.example.workers.dev'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('The form address must start with https:// (plain http is only allowed for localhost testing).');
  return url.origin;
}

export type FeedPage = { envelopes: IntakeEnvelope[]; nextAfter: number; more: boolean; serverTime: string; skipped: string[] };

export async function pullFeed(o: { baseUrl: string; token: string | null; after: number; formLabel: string; fetchFn?: FeedFetch; receivedAtUtc?: string; timeoutMs?: number }): Promise<FeedPage> {
  if (!o.baseUrl) throw new FeedError('not_configured', 'No hosted form is connected yet. Open Setup and enter the form address and feed key.');
  if (!o.token) throw new FeedError('not_configured', 'The feed key is missing on this computer. Open Setup and enter it again.');
  const base = checkBaseUrl(o.baseUrl);
  const f = o.fetchFn ?? (fetch as unknown as FeedFetch);
  let res;
  try { res = await f(`${base}/api/feed?after=${o.after}&limit=200`, { headers: { authorization: `Bearer ${o.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 20_000) }); }
  catch (e) { throw new FeedError('unreachable', `Could not reach the hosted form (${(e as Error).message.slice(0, 120)}). Check the internet connection and the address.`); }
  if (res.status === 401) throw new FeedError('unauthorized', 'The hosted form rejected the feed key. Enter the current key in Setup.');
  if (res.status === 503) throw new FeedError('server', 'The hosted form has no feed key configured. Set the FEED_TOKEN secret on the relay.');
  if (res.status === 404) throw new FeedError('not_a_relay', 'That address does not look like the shift-form relay (no feed found).');
  if (!res.ok) throw new FeedError('server', `The hosted form returned an error (HTTP ${res.status}).`);
  const j = await res.json();
  if (j?.service !== 'dsv-shift-relay' || !Array.isArray(j.items)) throw new FeedError('not_a_relay', 'That address did not answer like the shift-form relay.');
  const host = new URL(base).host;
  const received = o.receivedAtUtc ?? new Date().toISOString();
  const envelopes: IntakeEnvelope[] = [];
  const skipped: string[] = [];
  for (const it of j.items as { seq: number; id: string; receivedAt: string; answers: Record<string, string>; userAgent?: string }[]) {
    const t = Date.parse(it.receivedAt);
    if (!it.id || Number.isNaN(t) || !it.answers) { skipped.push(`feed item ${it.seq}: malformed`); continue; }
    const answers: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(it.answers)) {
      if (typeof v === 'string' && v.startsWith('[')) { try { answers[k] = JSON.parse(v); continue; } catch { /* keep text */ } }
      answers[k] = v;
    }
    envelopes.push({
      transport: 'hosted-form', environment: 'dsv', tenantId: host, formId: o.formLabel, responseId: it.id, schemaVersion: FORM_SCHEMA_VERSION,
      responder: { upn: null, displayName: typeof answers.guard_name === 'string' ? answers.guard_name : null, source: 'self_reported' },
      submittedAt: { raw: it.receivedAt, utc: new Date(t).toISOString(), source: 'relay_receipt' },
      receivedAtUtc: received, answers, raw: { relayHost: host, relaySeq: it.seq, userAgent: it.userAgent ?? '', original: it.answers },
    });
  }
  return { envelopes, nextAfter: Number(j.nextAfter) || o.after, more: !!j.more, serverTime: String(j.serverTime ?? ''), skipped };
}

/** One-shot connection test used by Setup: health (public), then the private feed with the key. */
export async function testRelay(o: { baseUrl: string; token: string | null; fetchFn?: FeedFetch }): Promise<{ ok: boolean; label: string | null; steps: { step: string; ok: boolean; detail: string }[] }> {
  const steps: { step: string; ok: boolean; detail: string }[] = [];
  let label: string | null = null;
  let base: string;
  try { base = checkBaseUrl(o.baseUrl); } catch (e) { return { ok: false, label, steps: [{ step: 'Form address', ok: false, detail: (e as Error).message }] }; }
  const f = o.fetchFn ?? (fetch as unknown as FeedFetch);
  try {
    const h = await f(`${base}/api/health`, { signal: AbortSignal.timeout(15_000) });
    const hj = h.ok ? await h.json() : null;
    steps.push({ step: 'Form is online', ok: !!hj?.ok, detail: hj?.ok ? base + '/f' + (hj.label ? ` — ${hj.label}` : '') : `HTTP ${h.status}` });
    label = hj?.label ?? null;
    if (!hj?.ok) return { ok: false, label, steps };
  } catch (e) { steps.push({ step: 'Form is online', ok: false, detail: `Could not reach it: ${(e as Error).message.slice(0, 100)}` }); return { ok: false, label, steps }; }
  try { const p = await pullFeed({ baseUrl: base, token: o.token, after: 0, formLabel: 'test', fetchFn: f }); steps.push({ step: 'Private feed key accepted', ok: true, detail: `${p.envelopes.length}${p.more ? '+' : ''} submission(s) waiting` }); }
  catch (e) { steps.push({ step: 'Private feed key accepted', ok: false, detail: (e as Error).message }); }
  return { ok: steps.every((s) => s.ok), label, steps };
}

/**
 * Pairs this computer with the relay: the app makes its own random feed key, sends only its SHA-256 hash together
 * with a single-use pairing code, and keeps the key in the OS secure store. The key itself never leaves the computer.
 */
export async function pairRelay(o: { baseUrl: string; code: string; label: string; fetchFn?: typeof fetch }): Promise<{ key: string; label: string | null }> {
  const base = checkBaseUrl(o.baseUrl);
  const { randomBytes, createHash } = await import('node:crypto');
  const key = randomBytes(32).toString('base64url');
  const keyHash = createHash('sha256').update(key).digest('hex');
  const f = o.fetchFn ?? fetch;
  let res: Response;
  try { res = await f(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: o.code, keyHash, label: o.label.slice(0, 60) }), signal: AbortSignal.timeout(15_000) }); }
  catch (e) { throw new FeedError('unreachable', `Could not reach the hosted form (${(e as Error).message.slice(0, 80)}). Check the internet connection and the address.`); }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new FeedError('unauthorized', j.error ?? `Pairing failed (HTTP ${res.status}).`);
  return { key, label: j.label ?? null };
}
