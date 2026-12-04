import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FORM_SCHEMA_VERSION, ALL_QUESTIONS } from '../../core/form-schema';
const QUESTIONS = ALL_QUESTIONS.filter((q) => !q.key.startsWith('note.')); // per-check notes share one title
import type { IntakeEnvelope } from '../../core/types';

/**
 * Approved CSV/JSON import path for dry runs while Graph approval is pending.
 * Accepts:
 *  - JSON: an array of IntakeEnvelope objects (e.g. exported by the demo or by a SharePoint
 *    Intake list export script), or {"items":[...]} with SharePoint Intake list fields.
 *  - CSV: one row per response. Columns: response_id, responder_upn, submitted_at_utc (ISO-8601
 *    with offset), optional form_id/tenant_id, plus one column per answer, headed with the
 *    stable key (e.g. "check.cctv") or the exact question title. Choice cells may contain
 *    the label or the code.
 * Imported identity is marked `import_unverified` and timestamps `import_column` — they are
 * never presented as authenticated Microsoft 365 submissions.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/** Answer labels used by form 1.1, so older Microsoft Forms exports still import. */
const OLD_LABELS: Record<string, string> = { 'Issue found': 'issue_found', 'Start-of-shift checklist': 'start_checklist', 'Add a shift update': 'shift_update' };
const byTitle = new Map(QUESTIONS.map((q) => [q.title.trim().toLowerCase(), q]));
const byKey = new Map(QUESTIONS.map((q) => [q.key, q]));

export function toCode(key: string, v: string): unknown {
  const q = byKey.get(key);
  if (!q?.choices) return v;
  if (q.type === 'multi_choice') {
    const parts = v.startsWith('[') ? (JSON.parse(v) as string[]) : v.split(';').map((x) => x.trim()).filter(Boolean);
    return parts.map((p) => q.choices!.find((c) => c.label === p || c.code === p)?.code ?? OLD_LABELS[p] ?? p);
  }
  return q.choices.find((c) => c.label === v || c.code === v)?.code ?? OLD_LABELS[v] ?? v;
}

export type ImportRowError = { row: number; message: string };

export function csvToEnvelopes(text: string, sourceName: string, environment: 'demo' | 'dsv', receivedAtUtc = new Date().toISOString()): { envelopes: IntakeEnvelope[]; errors: ImportRowError[] } {
  const rows = parseCsv(text);
  if (!rows.length) return { envelopes: [], errors: [{ row: 0, message: 'Empty file' }] };
  const head = rows[0].map((h) => h.trim());
  const colKey = head.map((h) => (byKey.has(h) ? h : byTitle.get(h.toLowerCase())?.key ?? h));
  const envelopes: IntakeEnvelope[] = [];
  const errors: ImportRowError[] = [];
  rows.slice(1).forEach((r, i) => {
    const rec: Record<string, string> = {};
    colKey.forEach((k, j) => { if (r[j] !== undefined && r[j] !== '') rec[k] = r[j]; });
    const rid = rec['response_id'] ?? rec['ID'] ?? rec['Id'];
    const sub = rec['submitted_at_utc'];
    if (!rid) return errors.push({ row: i + 2, message: 'Missing response_id' });
    if (!sub || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(sub)) return errors.push({ row: i + 2, message: 'submitted_at_utc must be ISO-8601 with Z or an offset (ambiguous local dates are rejected)' });
    const answers: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) if (byKey.has(k)) answers[k] = toCode(k, v);
    envelopes.push({
      transport: 'import-csv', environment,
      tenantId: rec['tenant_id'] ?? (environment === 'demo' ? 'demo' : 'import'),
      formId: rec['form_id'] ?? `import:${path.basename(sourceName)}`,
      responseId: rid, schemaVersion: rec['schema_version'] ?? FORM_SCHEMA_VERSION,
      responder: { upn: rec['responder_upn'] ?? null, displayName: rec['responder_name'] ?? null, source: 'import_unverified' },
      submittedAt: { raw: sub, utc: new Date(sub).toISOString(), source: 'import_column' },
      receivedAtUtc, answers, raw: { source: path.basename(sourceName), row: i + 2, record: rec },
    });
  });
  return { envelopes, errors };
}

function isEnvelope(x: any): x is IntakeEnvelope {
  return x && typeof x === 'object' && typeof x.responseId === 'string' && typeof x.formId === 'string' && x.answers && x.submittedAt?.utc && x.responder;
}

/** SharePoint Intake list item (fields as written by the Power Automate intake flow). */
export function sharePointItemToEnvelope(fields: Record<string, any>, environment: 'demo' | 'dsv'): IntakeEnvelope {
  const mapped = typeof fields.AnswersJson === 'string' ? JSON.parse(fields.AnswersJson) : fields.AnswersJson ?? {};
  // The flow stores answers keyed by stable key but with the Forms choice LABELS; translate to codes here.
  const answers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(mapped as Record<string, unknown>)) answers[k] = typeof v === 'string' && byKey.has(k) ? toCode(k, v) : v;
  const src = fields.SubmittedAtSource === 'forms_submitDate' ? 'forms_submitDate' : 'flow_receipt';
  return {
    transport: 'm365-forms', environment,
    tenantId: String(fields.TenantId), formId: String(fields.FormId), responseId: String(fields.ResponseId),
    schemaVersion: String(fields.SchemaVersion ?? FORM_SCHEMA_VERSION),
    responder: { upn: fields.ResponderUPN ?? null, displayName: fields.ResponderName ?? null, directoryId: fields.ResponderObjectId ?? null, source: fields.ResponderUPN ? 'forms_responder' : 'import_unverified' },
    submittedAt: { raw: String(fields.SubmittedAtRaw ?? fields.SubmittedAtUtc), utc: new Date(fields.SubmittedAtUtc).toISOString(), source: src },
    receivedAtUtc: new Date(fields.ReceivedAtUtc ?? fields.Created ?? Date.now()).toISOString(),
    answers,
    raw: typeof fields.RawJson === 'string' ? safeJson(fields.RawJson) : fields.RawJson ?? null,
    cloudAlert: fields.AlertState ? { state: fields.AlertState, at: fields.AlertAtUtc, ref: fields.AlertRef } : undefined,
  };
}
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return s; } };

export function jsonToEnvelopes(text: string, environment: 'demo' | 'dsv'): { envelopes: IntakeEnvelope[]; errors: ImportRowError[] } {
  const j = JSON.parse(text);
  const items: any[] = Array.isArray(j) ? j : Array.isArray(j.items) ? j.items : [];
  const envelopes: IntakeEnvelope[] = [];
  const errors: ImportRowError[] = [];
  items.forEach((x, i) => {
    try {
      if (isEnvelope(x)) {
        if (x.environment !== environment) throw new Error(`Envelope is for environment "${x.environment}"`);
        envelopes.push({ ...x, transport: x.transport === 'm365-forms' ? x.transport : 'import-json' });
      } else if (x.fields || x.ResponseId) envelopes.push(sharePointItemToEnvelope(x.fields ?? x, environment));
      else throw new Error('Unrecognised item');
    } catch (e) { errors.push({ row: i + 1, message: (e as Error).message }); }
  });
  return { envelopes, errors };
}

export function readImportFile(file: string, environment: 'demo' | 'dsv') {
  const text = fs.readFileSync(file, 'utf8');
  const res = file.toLowerCase().endsWith('.json') ? jsonToEnvelopes(text, environment) : csvToEnvelopes(text, file, environment);
  return { ...res, sha256: createHash('sha256').update(text).digest('hex') };
}
