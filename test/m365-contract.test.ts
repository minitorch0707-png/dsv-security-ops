import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { CHECKS, QUESTIONS } from '../src/core/form-schema';
import { normalizeAnswers } from '../src/core/normalize';
import { deriveExceptions } from '../src/core/rules';
import { sharePointItemToEnvelope } from '../src/adapters/import/import';

const root = path.resolve(__dirname, '..', 'm365');
const q = (k: string) => QUESTIONS.find((x) => x.key === k)!;
const labels = (k: string) => q(k).choices!.map((c) => c.label);

/** Evaluates the generated Power Automate expression (equals/and/or over Map_answers) in JS. */
function flowUrgent(expr: string, answers: Record<string, unknown>): boolean {
  const js = expr.replace(/^@/, '').replace(/outputs\('Map_answers'\)\?\['([^']+)'\]/g, (_m, k) => `A[${JSON.stringify(k)}]`)
    .replace(/\bequals\(/g, 'eq(').replace(/\band\(/g, 'all(').replace(/\bor\(/g, 'any(');
  // eslint-disable-next-line no-new-func
  const f = new Function('A', 'eq', 'all', 'any', `return (${js});`);
  return !!f(answers, (a: unknown, b: unknown) => a === b, (...x: boolean[]) => x.every(Boolean), (...x: boolean[]) => x.some(Boolean));
}

function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); }

function randomResponse(r: () => number): Record<string, unknown> {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const a: Record<string, unknown> = { submission_type: pick(labels('submission_type')), shift_start_date: '2026-11-24', shift_type: 'Weekday afternoon', attestation: labels('attestation')[0] };
  if (a.submission_type === labels('submission_type')[0]) {
    for (const c of CHECKS) a[`check.${c.key}`] = pick(labels(`check.${c.key}`));
    a.has_issue = pick(labels('has_issue'));
    if (a.has_issue === 'Yes') {
      a.affected_checks = JSON.stringify(labels('affected_checks').filter(() => r() < 0.3));
      a.issue_details = 'synthetic'; a.urgency = pick(labels('urgency')); a.outage_category = pick(labels('outage_category'));
      a.immediate_action = 'synthetic'; a.action_state = pick(labels('action_state')); a.management_notified = pick(labels('management_notified'));
    }
  } else if (a.submission_type === labels('submission_type')[1]) {
    a.update_kind = pick(labels('update_kind')); a.update_text = 'synthetic'; a.update_attention = pick(labels('update_attention'));
    a.update_outage_category = pick(labels('update_outage_category')); a.update_action_state = pick(labels('update_action_state'));
  } else {
    a.correction_ref = 'DSV-BRA-20261124-02'; a.correction_reason = 'synthetic'; a.correction_details = 'synthetic';
  }
  return a;
}

describe('Microsoft 365 kit contract', () => {
  const expr = fs.readFileSync(path.join(root, 'power-automate', 'urgent-rule.expression.txt'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'forms', 'mapping-manifest.v1.json'), 'utf8'));
  const def = JSON.parse(fs.readFileSync(path.join(root, 'forms', 'form-definition.v1.json'), 'utf8'));

  it('mapping manifest and form definition cover exactly the schema questions', () => {
    expect(manifest.questions.map((x: any) => x.key)).toEqual(QUESTIONS.map((x) => x.key));
    expect(def.sections.flatMap((s: any) => s.questions.map((x: any) => x.key)).sort()).toEqual(QUESTIONS.map((x) => x.key).sort());
    expect(def.settings).toMatchObject({ recordName: true, onePerPerson: false, whoCanRespond: expect.stringMatching(/organization/) });
  });

  it('the flow urgent expression mentions every configured urgent check, urgency and outage label', () => {
    for (const k of DEFAULT_SITE_CONFIG.alerts.urgentChecks) expect(expr).toContain(`'check.${k}'`);
    for (const u of DEFAULT_SITE_CONFIG.alerts.urgentUrgencies) expect(expr).toContain(`'${q('urgency').choices!.find((c) => c.code === u)!.label}'`);
    for (const o of DEFAULT_SITE_CONFIG.alerts.urgentOutageCategories) expect(expr).toContain(`'${q('outage_category').choices!.find((c) => c.code === o)!.label}'`);
  });

  it('the flow urgent decision equals the engine decision for 3000 random branch-consistent responses (labels → codes at ingest)', () => {
    const r = rng(42);
    let urgentSeen = 0;
    for (let i = 0; i < 3000; i++) {
      const labelsAnswers = randomResponse(r);
      const env = sharePointItemToEnvelope({ TenantId: 't', FormId: 'f', ResponseId: `r${i}`, SchemaVersion: '1.0.0', ResponderUPN: 'guard.a@example.test', SubmittedAtUtc: '2026-11-24T20:10:00Z', SubmittedAtSource: 'forms_submitDate', ReceivedAtUtc: '2026-11-24T20:10:05Z', AnswersJson: JSON.stringify(labelsAnswers) }, 'demo');
      const n = normalizeAnswers(env);
      const engine = deriveExceptions('BRA', n, DEFAULT_SITE_CONFIG.alerts).some((x) => x.urgent);
      const flowAnswers = { ...labelsAnswers };
      const flow = flowUrgent(expr, flowAnswers);
      if (engine !== flow) throw new Error(`Mismatch engine=${engine} flow=${flow} for ${JSON.stringify(labelsAnswers)}`);
      if (engine) urgentSeen++;
    }
    expect(urgentSeen).toBeGreaterThan(300);
  });

  it('SharePoint items with Forms labels are translated to stable codes and keep provenance', () => {
    const env = sharePointItemToEnvelope({ TenantId: 't', FormId: 'f', ResponseId: 'r1', ResponderUPN: 'guard.b@example.test', SubmittedAtRaw: '2026-11-24T20:10:00Z', SubmittedAtUtc: '2026-11-24T20:10:00Z', SubmittedAtSource: 'flow_receipt', ReceivedAtUtc: '2026-11-24T20:10:05Z',
      AnswersJson: JSON.stringify({ submission_type: labels('submission_type')[0], shift_type: 'Weekday afternoon', 'check.cctv': 'Issue found', affected_checks: JSON.stringify(['CCTV feeds and cameras']) }), AlertState: 'sent' }, 'dsv');
    expect(env.answers['submission_type']).toBe('start_checklist');
    expect(env.answers['shift_type']).toBe('weekday_afternoon');
    expect(env.answers['check.cctv']).toBe('issue_found');
    expect(env.answers['affected_checks']).toEqual(['cctv']);
    expect(env.submittedAt.source).toBe('flow_receipt');
    expect(env.responder.source).toBe('forms_responder');
    expect(env.cloudAlert?.state).toBe('sent');
  });
});
