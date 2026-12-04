import { createHash } from 'node:crypto';
import { checkByKey, SHIFT_TYPES } from './form-schema';
import type { CoverageSummary } from './coverage';
import { severityRank } from './rules';
import type { Severity, SlotStatus } from './types';

/** Frozen, ordered input for one briefing. Everything rendered is computed from this. */
export type ReportSnapshot = {
  snapshotVersion: 1;
  environment: 'demo' | 'dsv';
  siteId: string;
  siteName: string;
  timeZone: string;
  cadence: 'weekly' | 'daily';
  periodStart: string;
  periodEnd: string;
  summaryId: string;
  cutoffUtc: string;
  configVersion: string;
  rulesVersion: string;
  rosterVersions: string[];
  exampleRoster: boolean;
  formSchemaVersion: string;
  sync: { source: string; lastSuccessUtc: string | null; watermark: string | null; stale: boolean };
  slots: SnapSlot[];
  reports: SnapReport[];
  unassigned: SnapReport[];
  updates: SnapReport[];
  exceptions: SnapException[];
  coverage: CoverageSummary;
  prior: { summaryId: string; revision: number; coverage: CoverageSummary; securityExceptionsByCategory: Record<string, number> } | null;
};

export type SnapSlot = {
  slotKey: string; displayId: string; serviceDate: string; shiftType: string; startLocal: string; endLocal: string;
  status: SlotStatus; canonicalReportId: string | null; canonicalDisplayId: string | null; claimantReportIds: string[]; incompleteInspection: boolean; dstNote?: string;
};
export type SnapReport = {
  id: string; displayId: string; revision: number; kind: string; slotKey: string | null; status: string; timeliness: string;
  submittedAtUtc: string; receivedAtUtc: string; shiftType: string | null; shiftStartDate: string | null;
  checks: Record<string, string | null>; hasIssueFlag: string | null; urgency: string | null; outageCategory: string | null;
  actionState: string | null; managementNotified: string | null; updateKind?: string | null; updateAttention?: string | null;
  /** Verbatim guard free text (untrusted). Only passed to the local model in redacted form. */
  notes: string[];
};
export type SnapException = {
  id: string; displayId: string; kind: string; category: string; checkKey: string | null; severity: Severity; urgent: boolean; title: string;
  status: string; owner: string | null; dueDate: string | null; firstSeenUtc: string; lastSeenUtc: string; acknowledgedAtUtc: string | null;
  resolvedAtUtc: string | null; resolutionNote: string | null; notificationState: string | null;
  occurrencesInPeriod: { reportId: string; displayId: string; slotKey: string | null }[]; totalOccurrences: number; carriedOver: boolean;
};

export type Highlight = { id: string; text: string; refs: string[]; priority: number };
export type Pattern = { id: string; kind: 'recurring_check_issue' | 'repeated_skip' | 'repeated_late' | 'repeated_missing'; label: string; count: number; distinctCases: number; refs: string[]; note: string };

export type ReportFacts = {
  identification: { siteName: string; summaryId: string; cadence: string; periodStart: string; periodEnd: string; cutoffUtc: string; freshness: string; completeness: 'complete' | 'incomplete' | 'in_progress'; stale: boolean; environment: string; exampleRoster: boolean };
  highlights: Highlight[];
  coverage: CoverageSummary & { missingSlots: SnapSlot[]; lateSlots: SnapSlot[]; reviewSlots: SnapSlot[]; incompleteInspectionSlots: SnapSlot[]; pendingSlots: SnapSlot[] };
  exceptions: SnapException[]; // prioritized, security + review (coverage shown in coverage)
  exceptionCounts: { open: number; resolved: number; urgentOpen: number; total: number; reviewOpen: number };
  patterns: Pattern[];
  comparison: { priorSummaryId: string; lines: { label: string; prior: number; current: number }[] } | null;
  /** Allowed numbers and ids — used to validate model output. */
  allowedRefs: string[];
};

export const shiftLabel = (code: string | null) => SHIFT_TYPES.find((s) => s.code === code)?.label ?? code ?? 'Unknown shift';
const checkLabel = (k: string | null) => (k ? checkByKey(k)?.label ?? k : 'Other');

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Hash of the material input. Excludes run time and sync timestamps so unchanged data → same hash → no new revision. */
export function inputHash(s: ReportSnapshot): string {
  const { cutoffUtc: _c, sync, ...rest } = s;
  return createHash('sha256').update(canonicalJson({ ...rest, syncStale: sync.stale })).digest('hex').slice(0, 32);
}

const excPriority = (e: SnapException) => [e.status === 'resolved' ? 1 : 0, severityRank(e.severity), e.urgent ? 0 : 1, -e.occurrencesInPeriod.length, e.firstSeenUtc];
const cmp = (a: unknown[], b: unknown[]) => { for (let i = 0; i < a.length; i++) { if (a[i]! < b[i]!) return -1; if (a[i]! > b[i]!) return 1; } return 0; };

export function computeFacts(s: ReportSnapshot): ReportFacts {
  const c = s.coverage;
  const slotsBy = (st: SlotStatus[]) => s.slots.filter((x) => st.includes(x.status));
  const missingSlots = slotsBy(['missing']);
  const lateSlots = slotsBy(['complete_late']);
  const reviewSlots = slotsBy(['received_validation_issue', 'duplicate_review']);
  const pendingSlots = slotsBy(['pending']);
  const incompleteInspectionSlots = s.slots.filter((x) => x.incompleteInspection);
  const completeness: ReportFacts['identification']['completeness'] = c.complete ? 'complete' : c.pending > 0 ? 'in_progress' : 'incomplete';

  const exceptions = s.exceptions.filter((e) => e.kind !== 'coverage').slice().sort((a, b) => cmp(excPriority(a), excPriority(b)));
  const open = exceptions.filter((e) => e.status !== 'resolved');
  const security = exceptions.filter((e) => e.kind === 'security');
  const counts = { open: open.length, resolved: exceptions.length - open.length, urgentOpen: open.filter((e) => e.urgent).length, total: exceptions.length, reviewOpen: open.filter((e) => e.kind !== 'security').length };

  // ---- patterns (computed in code; ≥2 observations required — never a trend from one)
  const patterns: Pattern[] = [];
  const issueByCheck = new Map<string, { reports: Set<string>; cases: Set<string> }>();
  for (const e of security) {
    if (!e.checkKey) continue;
    const g = issueByCheck.get(e.checkKey) ?? { reports: new Set(), cases: new Set() };
    for (const o of e.occurrencesInPeriod) g.reports.add(o.displayId);
    if (e.occurrencesInPeriod.length) g.cases.add(e.displayId);
    issueByCheck.set(e.checkKey, g);
  }
  for (const [k, g] of [...issueByCheck].sort()) {
    if (g.reports.size >= 2) {
      const sameCase = g.cases.size === 1;
      patterns.push({
        id: `P-ISSUE-${k}`, kind: 'recurring_check_issue', label: `${checkLabel(k)} — issue reported on ${g.reports.size} shifts`, count: g.reports.size, distinctCases: g.cases.size,
        refs: [...g.reports, ...g.cases], note: sameCase ? `Grouped as 1 continuing issue (${[...g.cases][0]}) by the open-case rule.` : `${g.cases.size} separate cases.`,
      });
    }
  }
  const skips = new Map<string, string[]>();
  for (const r of s.reports) for (const [k, v] of Object.entries(r.checks)) if (v === 'not_checked') skips.set(k, [...(skips.get(k) ?? []), r.displayId]);
  for (const [k, refs] of [...skips].sort()) if (refs.length >= 2) patterns.push({ id: `P-SKIP-${k}`, kind: 'repeated_skip', label: `${checkLabel(k)} — not checked on ${refs.length} shifts`, count: refs.length, distinctCases: refs.length, refs, note: 'Inspection incomplete; reports still count as received.' });
  const byType = (slots: SnapSlot[]) => { const m = new Map<string, SnapSlot[]>(); for (const x of slots) m.set(x.shiftType, [...(m.get(x.shiftType) ?? []), x]); return m; };
  for (const [t, xs] of byType(lateSlots)) if (xs.length >= 2) patterns.push({ id: `P-LATE-${t}`, kind: 'repeated_late', label: `${shiftLabel(t)} — ${xs.length} late submissions`, count: xs.length, distinctCases: xs.length, refs: xs.map((x) => x.canonicalDisplayId ?? x.displayId), note: '' });
  for (const [t, xs] of byType(missingSlots)) if (xs.length >= 2) patterns.push({ id: `P-MISS-${t}`, kind: 'repeated_missing', label: `${shiftLabel(t)} — ${xs.length} missing checklists`, count: xs.length, distinctCases: xs.length, refs: xs.map((x) => x.displayId), note: '' });

  // ---- comparison (only with a prior published period)
  let comparison: ReportFacts['comparison'] = null;
  if (s.prior && s.prior.coverage.expected > 0) {
    const curSec: Record<string, number> = {};
    for (const e of security) if (e.occurrencesInPeriod.length) curSec[e.category] = (curSec[e.category] ?? 0) + 1;
    comparison = {
      priorSummaryId: s.prior.summaryId,
      lines: [
        { label: 'Expected shifts', prior: s.prior.coverage.expected, current: c.expected },
        { label: 'Accepted checklists', prior: s.prior.coverage.accepted, current: c.accepted },
        { label: 'Late', prior: s.prior.coverage.late, current: c.late },
        { label: 'Missing', prior: s.prior.coverage.missing, current: c.missing },
        { label: 'Security issues (cases)', prior: Object.values(s.prior.securityExceptionsByCategory).reduce((a, b) => a + b, 0), current: Object.values(curSec).reduce((a, b) => a + b, 0) },
      ],
    };
  }

  // ---- deterministic highlights (max 3, by importance)
  const hl: Highlight[] = [];
  const urgentOpen = open.filter((e) => e.urgent && e.kind === 'security');
  for (const e of urgentOpen.slice(0, 2)) {
    const n = e.occurrencesInPeriod.length;
    hl.push({ id: `H-${e.displayId}`, priority: 1, refs: [e.displayId, ...e.occurrencesInPeriod.map((o) => o.displayId)], text: `Open urgent: ${e.title.replace(/: issue found$/, '')} (${e.displayId})${n > 1 ? `, reported on ${n} shifts` : ''}; ${e.status === 'open' ? 'not yet acknowledged' : e.status.replace('_', ' ')}, owner ${e.owner ?? 'unassigned'}.` });
  }
  const gapBits: string[] = [];
  if (c.missing) gapBits.push(`${c.missing} missing`);
  if (c.validationIssue + c.duplicateReview) gapBits.push(`${c.validationIssue + c.duplicateReview} under review`);
  if (c.pending) gapBits.push(`${c.pending} not yet due`);
  const secOpenNonUrgent = open.filter((e) => e.kind === 'security' && !e.urgent);
  const incompleteNote = c.incompleteInspections ? ` ${c.incompleteInspections} received report(s) include a check marked Not checked.` : '';
  if (security.filter((e) => e.occurrencesInPeriod.length).length === 0 && urgentOpen.length === 0) {
    hl.push(c.complete
      ? { id: 'H-COVERAGE', priority: 2, refs: incompleteInspectionSlots.map((x) => x.canonicalDisplayId ?? x.displayId), text: `No exceptions reported across ${c.accepted} of ${c.expected} expected shifts.${incompleteNote}` }
      : { id: 'H-COVERAGE', priority: 2, refs: missingSlots.map((x) => x.displayId), text: `No exceptions reported in the ${c.accepted + c.validationIssue + c.duplicateReview} received reports; ${c.accepted} of ${c.expected} expected shifts accepted (${gapBits.join(', ')}).${incompleteNote}` });
  } else {
    hl.push({ id: 'H-COVERAGE', priority: 2, refs: missingSlots.map((x) => x.displayId), text: `Coverage: ${c.accepted} of ${c.expected} expected shifts accepted (${c.onTime} on time, ${c.late} late)${gapBits.length ? `; ${gapBits.join(', ')}` : ''}.` });
  }
  const highlighted = new Set(hl.flatMap((h) => h.refs.filter((r) => r.includes('-EX-'))));
  const recurring = patterns.find((p) => p.kind === 'recurring_check_issue' && !p.refs.some((r) => highlighted.has(r)))
    ?? patterns.find((p) => p.kind !== 'recurring_check_issue');
  if (recurring) hl.push({ id: `H-${recurring.id}`, priority: 3, refs: recurring.refs, text: `Recurring: ${recurring.label}. ${recurring.note}` });
  else if (c.incompleteInspections) hl.push({ id: 'H-INCOMPLETE', priority: 3, refs: incompleteInspectionSlots.map((x) => x.canonicalDisplayId ?? x.displayId), text: `${c.incompleteInspections} received report(s) include a check marked Not checked; the inspection is incomplete although the report is counted.` });
  else if (secOpenNonUrgent.length) hl.push({ id: 'H-OPEN', priority: 3, refs: secOpenNonUrgent.map((e) => e.displayId), text: `${secOpenNonUrgent.length} other open issue(s) awaiting follow-up.` });
  else if (counts.resolved) hl.push({ id: 'H-RESOLVED', priority: 3, refs: exceptions.filter((e) => e.status === 'resolved').map((e) => e.displayId), text: `${counts.resolved} issue(s) resolved this period.` });
  if (s.sync.stale) hl.unshift({ id: 'H-STALE', priority: 0, refs: [], text: s.sync.lastSuccessUtc ? `Data may be out of date: last successful sync ${s.sync.lastSuccessUtc}.` : 'No responses have been imported yet.' });

  const allowedRefs = [...new Set([...s.slots.map((x) => x.displayId), ...s.reports.map((r) => r.displayId), ...s.exceptions.map((e) => e.displayId), ...patterns.map((p) => p.id), ...s.updates.map((u) => u.displayId)])];
  return {
    identification: { siteName: s.siteName, summaryId: s.summaryId, cadence: s.cadence, periodStart: s.periodStart, periodEnd: s.periodEnd, cutoffUtc: s.cutoffUtc, freshness: s.sync.lastSuccessUtc ?? 'never', completeness, stale: s.sync.stale, environment: s.environment, exampleRoster: s.exampleRoster },
    highlights: hl.slice(0, 3),
    coverage: { ...c, missingSlots, lateSlots, reviewSlots, incompleteInspectionSlots, pendingSlots },
    exceptions,
    exceptionCounts: counts,
    patterns,
    comparison,
    allowedRefs,
  };
}
