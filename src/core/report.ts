import { createHash } from 'node:crypto';
import { checkByKey, SHIFT_TYPES } from './form-schema';
import type { CoverageSummary } from './coverage';
import { severityRank } from './rules';
import type { Severity, SlotStatus } from './types';
import { DateTime } from 'luxon';
import { BRIEF_LABEL, CHECK_SHORT, ISSUE_STATUS_LABEL, SHIFT_SHORT, plural, type BriefKey } from './labels';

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
  /** Earlier cases for the same check (only present when there are some). */
  earlier?: { displayId: string; firstSeenUtc: string }[];
};

export type Highlight = { id: string; text: string; refs: string[]; priority: number; /** Section heading shown before the text (Needs attention / Coverage / What changed). */ label?: string; key?: BriefKey };
export type Pattern = { id: string; kind: 'recurring_check_issue' | 'repeated_skip' | 'repeated_late' | 'repeated_missing'; label: string; count: number; distinctCases: number; refs: string[]; note: string };

export type ReportFacts = {
  identification: { siteName: string; summaryId: string; cadence: string; periodStart: string; periodEnd: string; cutoffUtc: string; freshness: string; completeness: 'complete' | 'incomplete' | 'in_progress'; stale: boolean; environment: string; exampleRoster: boolean };
  highlights: Highlight[];
  coverage: CoverageSummary & { missingSlots: SnapSlot[]; lateSlots: SnapSlot[]; reviewSlots: SnapSlot[]; incompleteInspectionSlots: SnapSlot[]; pendingSlots: SnapSlot[] };
  exceptions: SnapException[]; // prioritized, security + review (coverage shown in coverage)
  exceptionCounts: { open: number; resolved: number; urgentOpen: number; total: number; reviewOpen: number };
  patterns: Pattern[];
  comparison: { priorSummaryId: string; lines: { label: string; prior: number; current: number }[] } | null;
  /** The one-minute briefing: the same three sections in the app, the PDF and Ask. */
  brief: Brief;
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

/** Same order everywhere (briefing, PDF, Ask): unresolved, urgent, most severe, then the most recently reported first. */
const excPriority = (e: SnapException) => [e.status === 'resolved' ? 1 : 0, e.urgent ? 0 : 1, severityRank(e.severity), negTime(e.lastSeenUtc)];
const negTime = (iso: string) => -Date.parse(iso);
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

  const brief = computeBrief(s, { open, security, patterns, comparison, missingSlots, pendingSlots, lateSlots, reviewSlots });
  const hl: Highlight[] = brief.order.map((k, i) => ({ id: `H-${k.toUpperCase()}`, key: k, label: BRIEF_LABEL[k], text: brief.sections[k].headline, refs: brief.sections[k].refs, priority: i + 1 }));

  const allowedRefs = [...new Set([...s.slots.map((x) => x.displayId), ...s.reports.map((r) => r.displayId), ...s.exceptions.map((e) => e.displayId), ...patterns.map((p) => p.id), ...s.updates.map((u) => u.displayId)])];
  return {
    identification: { siteName: s.siteName, summaryId: s.summaryId, cadence: s.cadence, periodStart: s.periodStart, periodEnd: s.periodEnd, cutoffUtc: s.cutoffUtc, freshness: s.sync.lastSuccessUtc ?? 'never', completeness, stale: s.sync.stale, environment: s.environment, exampleRoster: s.exampleRoster },
    highlights: hl,
    brief,
    coverage: { ...c, missingSlots, lateSlots, reviewSlots, incompleteInspectionSlots, pendingSlots },
    exceptions,
    exceptionCounts: counts,
    patterns,
    comparison,
    allowedRefs,
  };
}


// ---------------------------------------------------------------- one-minute briefing

export type BriefItem = { text: string; refs: string[]; when?: string | null; owner?: string | null; status?: string; urgent?: boolean; displayId?: string };
export type BriefSection = { key: BriefKey; label: string; headline: string; refs: string[]; items: BriefItem[]; next?: string | null };
export type Brief = { order: BriefKey[]; sections: Record<BriefKey, BriefSection>; reportsCovered: number; limitedByCoverage: boolean };

const shortDay = (d: string) => DateTime.fromISO(d, { zone: 'utc' }).toFormat('EEE MMM d');
const localWhen = (utc: string, zone: string) => DateTime.fromISO(utc, { zone: 'utc' }).setZone(zone).toFormat('EEE MMM d HH:mm');
const slotName = (x: SnapSlot) => `${shortDay(x.serviceDate)} ${SHIFT_SHORT[x.shiftType] ?? shiftLabel(x.shiftType)}`;
const listNames = (xs: string[], max = 2) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`);
export const issueName = (e: { title: string; checkKey: string | null }) => (e.checkKey && CHECK_SHORT[e.checkKey] ? `${CHECK_SHORT[e.checkKey]}${/not checked/i.test(e.title) ? ' not checked' : ''}` : e.title.replace(/: issue found$/i, '').replace(/^Missing start-of-shift checklist: /, 'Missing checklist '));

/** The guard's own words for this issue, trimmed: the line about this check if they wrote one per check. */
export function issueDetail(s: ReportSnapshot, e: SnapException, max = 60): string | null {
  const reps = [...s.reports, ...s.updates, ...s.unassigned];
  for (const o of e.occurrencesInPeriod) {
    const r = reps.find((x) => x.id === o.reportId);
    const note = r?.notes[0];
    if (!note) continue;
    const lines = note.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const mine = (e.checkKey && lines.find((l) => l.toLowerCase().startsWith(`${e.checkKey}:`))) || lines[0];
    const t = mine.replace(/^[a-z_]+:\s*/i, '').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]').trim().replace(/[.;]+$/, '');
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
  }
  return null;
}

function computeBrief(s: ReportSnapshot, x: { open: SnapException[]; security: SnapException[]; patterns: Pattern[]; comparison: ReportFacts['comparison']; missingSlots: SnapSlot[]; pendingSlots: SnapSlot[]; lateSlots: SnapSlot[]; reviewSlots: SnapSlot[] }): Brief {
  const c = s.coverage;
  const z = s.timeZone;
  const received = c.accepted + c.validationIssue + c.duplicateReview;
  const reportsCovered = received + c.unassignedInputs;
  const periodStartUtc = s.slots[0] ? DateTime.fromISO(`${s.periodStart}T00:00`, { zone: z }).toUTC().toISO()! : `${s.periodStart}T00:00:00Z`;

  // ---- Needs attention: unresolved problems, urgent first (same priority order as the exception table)
  const items: BriefItem[] = x.open.map((e) => {
    const detail = issueDetail(s, e);
    return {
      displayId: e.displayId, urgent: e.urgent, status: ISSUE_STATUS_LABEL[e.status] ?? e.status, owner: e.owner, when: localWhen(e.firstSeenUtc, z),
      refs: [e.displayId, ...e.occurrencesInPeriod.map((o) => o.displayId)],
      text: `${e.urgent ? 'URGENT: ' : ''}${issueName(e)}${detail ? ` — ${detail}` : ''}`,
    };
  });
  let attention: string;
  if (!items.length) attention = reportsCovered ? `Nothing unresolved. No problems reported in the ${plural(reportsCovered, 'report')} received.` : 'No reports received yet, so nothing can be concluded.';
  else {
    const t = items[0];
    attention = `${t.text}. Reported ${t.when}; ${t.owner ? `owner ${t.owner}` : 'no owner recorded'}; ${t.status!.toLowerCase()}.${items.length > 1 ? ` Plus ${items.length - 1} more unresolved.` : ''}`;
  }
  const attnNext = items.length ? (items[0].owner ? (x.open[0].status === 'open' ? `Next: ${items[0].owner} to acknowledge ${x.open[0].displayId}.` : `Next: confirm progress on ${x.open[0].displayId} with ${items[0].owner}.`) : `Next: assign an owner for ${x.open[0].displayId}.`) : null;

  // ---- Coverage
  const dueSoFar = c.expected - c.pending;
  const parts: string[] = [];
  if (c.expected === 0) parts.push('No shifts scheduled in this period.');
  else {
    parts.push(c.pending ? `${received} of ${dueSoFar} shifts due so far submitted` : `${received} of ${c.expected} expected shifts submitted`);
    if (c.missing) parts.push(`missing: ${listNames(x.missingSlots.map(slotName))}`);
    if (c.late) parts.push(`${c.late} late`);
    if (c.validationIssue + c.duplicateReview) parts.push(`${c.validationIssue + c.duplicateReview} under review`);
    if (c.pending) parts.push(`${c.pending} still due`);
    if (c.incompleteInspections) parts.push(`${c.incompleteInspections} with a check not done`);
  }
  const limited = c.missing > 0 || received === 0;
  let coverage = parts.length > 1 || c.expected ? `${parts.join('; ')}.` : parts[0];
  if (c.expected && limited) coverage += received === 0 ? ' Nothing is known about these shifts yet.' : ` We don't know what happened on the missing ${c.missing === 1 ? 'shift' : 'shifts'}.`;
  const covItems: BriefItem[] = [
    ...x.missingSlots.map((m) => ({ text: `${slotName(m)}: missing`, refs: [m.displayId] })),
    ...x.reviewSlots.map((m) => ({ text: `${slotName(m)}: under review`, refs: [m.canonicalDisplayId ?? m.displayId] })),
    ...x.lateSlots.map((m) => ({ text: `${slotName(m)}: late`, refs: [m.canonicalDisplayId ?? m.displayId] })),
    ...x.pendingSlots.map((m) => ({ text: `${slotName(m)}: still due`, refs: [m.displayId] })),
  ];

  // ---- What changed: new, recurring, resolved, compared with the previous comparable period
  const inPeriod = x.security.filter((e) => e.occurrencesInPeriod.length);
  const fresh = inPeriod.filter((e) => e.firstSeenUtc >= periodStartUtc && !e.earlier?.length);
  const recurring = inPeriod.filter((e) => !fresh.includes(e));
  const resolved = x.security.filter((e) => e.status === 'resolved' && e.resolvedAtUtc && e.resolvedAtUtc >= periodStartUtc);
  const progressed = x.security.filter((e) => e.status === 'in_progress' || e.status === 'acknowledged');
  const changeItems: BriefItem[] = [];
  const onShifts = (e: SnapException) => (e.occurrencesInPeriod.length > 1 ? ` (on ${e.occurrencesInPeriod.length} shifts)` : '');
  for (const e of fresh) changeItems.push({ displayId: e.displayId, refs: [e.displayId, ...e.occurrencesInPeriod.map((o) => o.displayId)], text: `New: ${issueName(e)}${onShifts(e)}` });
  for (const e of recurring) {
    const before = e.earlier?.length ?? 0;
    const bits = [before ? `${plural(before, 'earlier case')}, last ${shortDay(DateTime.fromISO(e.earlier![before - 1].firstSeenUtc).setZone(z).toISODate()!)}` : '', e.occurrencesInPeriod.length > 1 ? `on ${e.occurrencesInPeriod.length} shifts this period` : '', e.firstSeenUtc < periodStartUtc ? `open since ${shortDay(DateTime.fromISO(e.firstSeenUtc).setZone(z).toISODate()!)}` : ''].filter(Boolean);
    changeItems.push({ displayId: e.displayId, refs: [e.displayId, ...(e.earlier ?? []).map((y) => y.displayId), ...e.occurrencesInPeriod.map((o) => o.displayId)], text: `Happened before: ${issueName(e)} (${bits.join('; ')})` });
  }
  for (const e of resolved) changeItems.push({ displayId: e.displayId, refs: [e.displayId], text: `Resolved: ${issueName(e)}${e.resolutionNote ? ` (${e.resolutionNote.slice(0, 60)})` : ''}` });
  for (const e of progressed) if (!changeItems.some((i) => i.displayId === e.displayId)) changeItems.push({ displayId: e.displayId, refs: [e.displayId], text: `Progress: ${issueName(e)} is ${ISSUE_STATUS_LABEL[e.status].toLowerCase()}${e.owner ? ` (owner ${e.owner})` : ''}` });
  for (const p of x.patterns.filter((p) => p.kind !== 'recurring_check_issue')) changeItems.push({ refs: p.refs, text: `Pattern: ${p.label}` });
  const cmpIssues = x.comparison?.lines.find((l) => l.label.startsWith('Security'));
  const cmpMissing = x.comparison?.lines.find((l) => l.label === 'Missing');
  const headBits: string[] = [];
  if (fresh.length) headBits.push(`new: ${listNames(fresh.map((e) => issueName(e) + onShifts(e)))}`);
  if (recurring.length) headBits.push(`happened before: ${listNames(recurring.map((e) => `${issueName(e)} (${e.earlier?.length ? `${plural(e.earlier.length, 'earlier case')}` : `open since ${shortDay(DateTime.fromISO(e.firstSeenUtc).setZone(z).toISODate()!)}`})`))}`);
  if (resolved.length) headBits.push(`${resolved.length} resolved`);
  if (cmpIssues) headBits.push(`${plural(cmpIssues.current, 'issue')} vs ${cmpIssues.prior} the week before`);
  if (cmpMissing && cmpMissing.current !== cmpMissing.prior) headBits.push(`missing ${cmpMissing.current} vs ${cmpMissing.prior}`);
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  let changed = headBits.length ? `${cap(headBits.join('; '))}.` : (reportsCovered ? 'No new, recurring or resolved issues in this period.' : 'Nothing to compare yet.');
  if (attnNext) changed += ` ${attnNext}`;
  const refsOf = (xs: BriefItem[]) => [...new Set(xs.flatMap((i) => i.refs))];

  const sections: Record<BriefKey, BriefSection> = {
    attention: { key: 'attention', label: BRIEF_LABEL.attention, headline: attention, refs: refsOf(items.slice(0, 1)).slice(0, 4), items, next: attnNext },
    coverage: { key: 'coverage', label: BRIEF_LABEL.coverage, headline: coverage, refs: x.missingSlots.map((m) => m.displayId).slice(0, 4), items: covItems },
    changed: { key: 'changed', label: BRIEF_LABEL.changed, headline: changed, refs: refsOf(changeItems).slice(0, 4), items: changeItems, next: attnNext },
  };
  // Highest-priority finding first: an unresolved problem; otherwise missing reports.
  const order: BriefKey[] = !items.length && c.missing ? ['coverage', 'attention', 'changed'] : ['attention', 'coverage', 'changed'];
  return { order, sections, reportsCovered, limitedByCoverage: limited };
}
