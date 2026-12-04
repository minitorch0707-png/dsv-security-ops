/**
 * "Ask about reports": read-only Q&A grounded in the saved shift records.
 * Retrieval is deterministic (keyword/date/check scoring). The local model (if available) may only
 * phrase an answer from the retrieved records and must cite their IDs; any answer citing an ID that
 * was not retrieved is rejected and the deterministic answer is used. No tools, no writes, no network
 * beyond the loopback Ollama endpoint.
 */
import { DateTime } from 'luxon';
import { CHECKS } from './form-schema';
import { assertLocalOnly, type AiConfig, type FetchLike } from './ai/ollama';
import type { DB } from '../store/db';

export type ChatRecord = { id: string; displayId: string; date: string | null; shift: string | null; kind: string; status: string; timeliness: string; who: string | null; issues: string[]; badChecks: string[]; notes: string; text: string };
export type ChatAnswer = { answer: string; sources: { displayId: string; id: string }[]; mode: 'ollama' | 'deterministic'; established: boolean; fallbackReason: string | null; considered: number };

export const STOP = new Set('the a an and or of to in on at for is are was were what which who when where how many any did does do show tell me about all with from that this there their it its be by as has have had been'.split(' '));
export const GENERIC = new Set('issue issues problem problems broken fail failed failure fault faulty damaged damage late missing urgent concern concerns discrepancy report reports shift shifts check checks checked week weekly daily day today yesterday guard guards happened reported submitted record records status any'.split(' '));
export const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\-\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));

export function loadRecords(db: DB, limit = 1500): ChatRecord[] {
  const rows = db.prepare('SELECT id, display_id, kind, status, timeliness, service_date, shift_start_date, shift_type, responder_name, submitted_at_utc, normalized_json FROM shift_reports ORDER BY submitted_at_utc DESC LIMIT ?').all(limit) as any[];
  return rows.map((r) => {
    let n: any = {}; try { n = JSON.parse(r.normalized_json); } catch { /* ignore */ }
    const bad = (n.checks ?? []).filter((c: any) => c.status === 'issue_found').map((c: any) => CHECKS.find((x) => x.key === c.key)?.label ?? c.key);
    const issues = [n.discrepancy?.details, n.discrepancy?.immediateAction, n.discrepancy?.skippedExplanation, n.update?.details].filter(Boolean) as string[];
    const notes = [n.checkNotes, n.naReasons].filter(Boolean).join(' ');
    const date = r.service_date ?? r.shift_start_date ?? null;
    const text = [r.display_id, date, r.shift_type, r.kind, r.status, r.timeliness, r.responder_name, ...bad, ...issues, notes].filter(Boolean).join(' ');
    return { id: r.id, displayId: r.display_id, date, shift: r.shift_type, kind: r.kind, status: r.status, timeliness: r.timeliness, who: r.responder_name ?? null, issues, badChecks: bad, notes, text };
  });
}

export function retrieve(recs: ChatRecord[], q: string, timeZone: string, nowIso: string, max = 12): ChatRecord[] {
  const qw = words(q);
  const today = DateTime.fromISO(nowIso).setZone(timeZone).toISODate()!;
  const dates = new Set<string>(q.match(/\d{4}-\d{2}-\d{2}/g) ?? []);
  if (/\btoday\b/i.test(q)) dates.add(today);
  if (/\byesterday\b/i.test(q)) dates.add(DateTime.fromISO(today).minus({ days: 1 }).toISODate()!);
  const wantsProblem = /issue|problem|broken|fail|fault|damag|late|missing|urgent|concern|discrep|not working|unsafe/i.test(q);
  const wantsWeek = /this week|week/i.test(q);
  const weekStart = DateTime.fromISO(today).startOf('week').toISODate()!;
  const content = qw.filter((w) => !GENERIC.has(w) && !/^\d{4}-\d{2}-\d{2}$/.test(w));
  const scored = recs.map((r) => {
    const t = r.text.toLowerCase();
    let s = 0;
    const hit = content.filter((w) => t.includes(w));
    // A question about specific things (names, equipment, checks) must match at least one of them; generic words alone cannot.
    if (content.length && !hit.length && !(r.date && dates.has(r.date))) return { r, s: 0 };
    for (const w of qw) if (t.includes(w)) s += w.length > 4 ? 2 : 1;
    if (r.date && dates.has(r.date)) s += 6;
    if (wantsWeek && r.date && r.date >= weekStart) s += 2;
    if (wantsProblem && (r.badChecks.length || r.issues.length || r.timeliness === 'late' || /needs_review|duplicate/.test(r.status))) s += 3;
    if (/^DSV-/i.test(q.trim()) && t.includes(q.trim().toLowerCase())) s += 20;
    return { r, s };
  }).filter((x) => x.s >= (qw.length ? 2 : 1)).sort((a, b) => b.s - a.s);
  return scored.slice(0, max).map((x) => x.r);
}

const line = (r: ChatRecord) => `[${r.displayId}] ${r.date ?? 'unknown date'} ${r.shift ?? ''} (${r.status}${r.timeliness === 'late' ? ', late' : ''})${r.who ? ` by ${r.who}` : ''}${r.badChecks.length ? ` — issues on: ${r.badChecks.join(', ')}` : ''}${r.issues.length ? ` — ${r.issues[0].slice(0, 160)}` : ''}`;

export function deterministicAnswer(q: string, hits: ChatRecord[], total: number): ChatAnswer {
  const src = (rs: ChatRecord[]) => rs.map((r) => ({ displayId: r.displayId, id: r.id }));
  if (total === 0) return { answer: 'There are no saved shift records yet, so I cannot answer. Records appear here after the first form submission arrives.', sources: [], mode: 'deterministic', established: false, fallbackReason: null, considered: 0 };
  if (!hits.length) return { answer: `The saved records do not establish an answer to that. I searched ${total} record(s) and found none that match the question. Try a date (YYYY-MM-DD), a check name, or a guard name.`, sources: [], mode: 'deterministic', established: false, fallbackReason: null, considered: total };
  return { answer: `I found ${hits.length} matching record(s) out of ${total}:\n` + hits.map(line).join('\n'), sources: src(hits), mode: 'deterministic', established: true, fallbackReason: null, considered: total };
}

const SYSTEM = [
  'You answer questions about security shift reports using ONLY the records provided.',
  'Never use outside knowledge. Never guess. If the records do not establish the answer, set established=false and say exactly that.',
  'Cite the record IDs (displayId) that support every claim in "sources". Do not cite IDs that are not in the provided records.',
  'You cannot change anything. Reply as JSON: {"answer": string, "sources": string[], "established": boolean}.',
].join(' ');
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' }, sources: { type: 'array', items: { type: 'string' } }, established: { type: 'boolean' } }, required: ['answer', 'sources', 'established'] };

export async function askReports(db: DB, o: { question: string; timeZone: string; ai: AiConfig; fetchFn?: FetchLike; now?: () => string }): Promise<ChatAnswer> {
  const q = o.question.trim().slice(0, 500);
  if (!q) throw new Error('Type a question first.');
  const now = o.now ?? (() => new Date().toISOString());
  const recs = loadRecords(db);
  const hits = retrieve(recs, q, o.timeZone, now());
  const det = deterministicAnswer(q, hits, recs.length);
  if (!hits.length || !o.ai.enabled) return { ...det, fallbackReason: o.ai.enabled ? null : 'Local AI is switched off; showing the matching records.' };
  try {
    assertLocalOnly(o.ai);
    const f = o.fetchFn ?? (fetch as unknown as FetchLike);
    const ctrl = AbortSignal.timeout(o.ai.requestTimeoutMs);
    const res = await f(`${o.ai.baseUrl}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctrl, body: JSON.stringify({ model: o.ai.model, stream: false, think: false, format: SCHEMA, options: { temperature: 0, seed: 7 }, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify({ question: q, records: hits.map((r) => ({ displayId: r.displayId, date: r.date, shift: r.shift, status: r.status, timeliness: r.timeliness, guard: r.who, issueChecks: r.badChecks, issueDetails: r.issues, notes: r.notes })) }) }] }) });
    if (!res.ok) return { ...det, fallbackReason: `Ollama HTTP ${res.status}; showing the matching records.` };
    const j = await res.json();
    const out = JSON.parse(String(j?.message?.content ?? '{}'));
    const byId = new Map(hits.map((r) => [r.displayId.toUpperCase(), r]));
    const cited = (Array.isArray(out.sources) ? out.sources : []).map((s: unknown) => byId.get(String(s).toUpperCase()));
    if (typeof out.answer !== 'string' || !out.answer.trim()) return { ...det, fallbackReason: 'Model gave no usable answer; showing the matching records.' };
    if (cited.some((c: unknown) => !c)) return { ...det, fallbackReason: 'Model cited a record that was not retrieved; its answer was discarded.' };
    // every ID mentioned in the prose must also be a retrieved record
    for (const m of out.answer.match(/DSV-[A-Z0-9-]+/gi) ?? []) if (!byId.has(m.toUpperCase())) return { ...det, fallbackReason: 'Model mentioned an unknown record ID; its answer was discarded.' };
    if (out.established === true && cited.length === 0) return { ...det, fallbackReason: 'Model gave an answer without sources; showing the matching records.' };
    const uniq = [...new Map((cited as ChatRecord[]).map((r) => [r.id, r])).values()];
    return { answer: out.answer.trim(), sources: uniq.map((r) => ({ displayId: r.displayId, id: r.id })), mode: 'ollama', established: out.established === true, fallbackReason: null, considered: recs.length };
  } catch (e) {
    return { ...det, fallbackReason: `Ollama unavailable (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message}); showing the matching records.` };
  }
}
