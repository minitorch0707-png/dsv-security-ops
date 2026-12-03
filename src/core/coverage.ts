import type { Slot } from './roster';
import type { SlotStatus, Timeliness } from './types';

/** Minimal shape of a start-of-shift report needed for coverage. */
export type CoverageReport = {
  id: string;
  displayId: string;
  slotKey: string | null;
  kind: string;
  status: string;
  timeliness: Timeliness;
  receivedAtUtc: string;
  submittedAtUtc: string;
  hasNotChecked: boolean;
};

export type SlotCoverage = {
  slot: Slot;
  status: SlotStatus;
  canonicalReportId: string | null;
  canonicalDisplayId: string | null;
  claimantReportIds: string[];
  incompleteInspection: boolean;
};

export type CoverageSummary = {
  expected: number; // active scheduled slots
  cancelled: number;
  onTime: number;
  late: number;
  missing: number;
  pending: number;
  validationIssue: number;
  duplicateReview: number;
  accepted: number; // onTime + late
  receivedInputs: number; // all start-of-shift inputs received (incl. duplicates/invalid), excl. transport retries
  unassignedInputs: number; // start inputs not matched to a slot
  incompleteInspections: number; // received canonical checklists containing a Not checked item
  complete: boolean; // every expected slot accepted
};

/**
 * Deterministic slot status as of `cutoffUtc`. Only start-of-shift checklists count;
 * updates and corrections never fill a slot. Transport retries never create a second
 * report (idempotent ingest), so they cannot change these numbers.
 */
export function computeCoverage(slots: Slot[], reports: CoverageReport[], cutoffUtc: string): { slots: SlotCoverage[]; summary: CoverageSummary; unassigned: CoverageReport[] } {
  const visible = reports.filter((r) => r.kind === 'start_checklist' && r.receivedAtUtc <= cutoffUtc && !['superseded', 'rejected'].includes(r.status));
  const bySlot = new Map<string, CoverageReport[]>();
  for (const r of visible) if (r.slotKey) bySlot.set(r.slotKey, [...(bySlot.get(r.slotKey) ?? []), r]);
  const out: SlotCoverage[] = slots.map((slot) => {
    const claimants = bySlot.get(slot.slotKey) ?? [];
    let status: SlotStatus;
    let canonical: CoverageReport | null = null;
    if (slot.cancelled) status = 'cancelled';
    else if (claimants.length > 1 || claimants.some((c) => c.status === 'duplicate_review')) status = 'duplicate_review';
    else if (claimants.length === 1) {
      const c = claimants[0];
      if (c.status === 'accepted') { canonical = c; status = c.timeliness === 'late' ? 'complete_late' : 'complete_on_time'; }
      else status = 'received_validation_issue';
    } else status = cutoffUtc < slot.dueUtc ? 'pending' : 'missing';
    return {
      slot, status,
      canonicalReportId: canonical?.id ?? null,
      canonicalDisplayId: canonical?.displayId ?? (claimants.length === 1 ? claimants[0].displayId : null),
      claimantReportIds: claimants.map((c) => c.id),
      incompleteInspection: !!canonical?.hasNotChecked,
    };
  });
  const active = out.filter((s) => s.status !== 'cancelled');
  const count = (st: SlotStatus) => active.filter((s) => s.status === st).length;
  const slotKeys = new Set(slots.map((s) => s.slotKey));
  const inPeriod = visible.filter((r) => r.slotKey && slotKeys.has(r.slotKey));
  const summary: CoverageSummary = {
    expected: active.length,
    cancelled: out.length - active.length,
    onTime: count('complete_on_time'),
    late: count('complete_late'),
    missing: count('missing'),
    pending: count('pending'),
    validationIssue: count('received_validation_issue'),
    duplicateReview: count('duplicate_review'),
    accepted: count('complete_on_time') + count('complete_late'),
    receivedInputs: inPeriod.length,
    unassignedInputs: 0,
    incompleteInspections: active.filter((s) => s.incompleteInspection).length,
    complete: active.length > 0 && active.every((s) => s.status === 'complete_on_time' || s.status === 'complete_late'),
  };
  return { slots: out, summary, unassigned: [] };
}
