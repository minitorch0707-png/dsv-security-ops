import type { AlertRules } from './config';
import { checkByKey } from './form-schema';
import type { ExceptionKind, NormalizedSubmission, Severity } from './types';

/**
 * Deterministic exception derivation. Conditions come from the submitted STATUSES and
 * structured choices, never from prose: a note saying "all clear" never suppresses an
 * explicit urgent flag, outage, Issue found, or Not checked.
 *
 * Alerts are advisory in this standalone app: responses are only seen after import, so guards are told to phone their supervisor.
 */
export type ExceptionCandidate = {
  /** Deterministic grouping key; an open case with the same key is a continuing issue. */
  caseKey: string;
  kind: ExceptionKind;
  category: string;
  checkKey: string | null;
  severity: Severity;
  urgent: boolean; // routes immediately via the alert path
  title: string;
  reasons: string[]; // which rules fired (for the audit trail)
};

const sevRank: Record<Severity, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
export const maxSeverity = (a: Severity, b: Severity): Severity => (sevRank[a] <= sevRank[b] ? a : b);
export const severityRank = (s: Severity) => sevRank[s];

function outageCategoryForCheck(checkKey: string): string {
  return checkByKey(checkKey)?.category ?? 'other';
}

export function deriveExceptions(siteId: string, n: NormalizedSubmission, rules: AlertRules): ExceptionCandidate[] {
  const out: ExceptionCandidate[] = [];
  const d = n.discrepancy;
  const guardUrgent = !!d && ((d.urgency && rules.urgentUrgencies.includes(d.urgency)) || (d.outageCategory && rules.urgentOutageCategories.includes(d.outageCategory)));
  const guardUnsure = d?.urgency === 'unsure';

  if (n.submissionType === 'start_checklist') {
    for (const c of n.checks) {
      if (c.status === 'issue_found') {
        const reasons = ['check_status:issue_found'];
        let severity: Severity = 'medium';
        let urgent = false;
        // form 1.3+: the guard's own severity per deficiency decides; the site policy list applies to older forms
        if (!d?.urgentChecks && rules.urgentChecks.includes(c.key)) { urgent = true; severity = 'urgent'; reasons.push(`policy:urgent_check:${c.key}`); }
        if (d?.urgentChecks ? d.urgentChecks.includes(c.key) : guardUrgent && (d!.affectedChecks.includes(c.key) || d!.affectedChecks.length === 0 || d!.affectedChecks.every((x) => x === 'other'))) {
          urgent = true; severity = 'urgent'; reasons.push(`guard_flag:${d!.urgency}/${d!.outageCategory}`);
        }
        if (!urgent && guardUnsure && rules.routeUnsureToReview) { severity = 'high'; reasons.push('guard_flag:unsure→review'); }
        out.push({
          caseKey: `${siteId}|check|${c.key}`, kind: 'security', category: outageCategoryForCheck(c.key), checkKey: c.key,
          severity, urgent, title: `${checkByKey(c.key)?.label ?? c.key}: deficiency`, reasons,
        });
      } else if (c.status === 'not_checked') {
        out.push({
          caseKey: `${siteId}|skipped|${c.key}`, kind: 'data_quality', category: 'incomplete_check', checkKey: c.key, severity: 'low', urgent: false,
          title: `${checkByKey(c.key)?.label ?? c.key}: not checked`, reasons: ['check_status:not_checked'],
        });
      }
    }
    // Guard flagged an urgent/outage concern that is not tied to any Issue-found check (e.g. "Other").
    if (guardUrgent && !out.some((x) => x.urgent)) {
      out.push({
        caseKey: `${siteId}|guard_flag|${d!.outageCategory ?? d!.urgency}`, kind: 'security', category: d!.outageCategory && d!.outageCategory !== 'none' ? d!.outageCategory : 'other', checkKey: null,
        severity: 'urgent', urgent: true, title: `Guard-reported ${d!.urgency === 'outage' ? 'outage' : 'urgent concern'}`, reasons: [`guard_flag:${d!.urgency}/${d!.outageCategory}`],
      });
    } else if (d && n.hasIssueFlag === 'yes' && d.affectedChecks.includes('other') && !guardUrgent) {
      out.push({
        caseKey: `${siteId}|other|observation`, kind: 'security', category: 'other', checkKey: null, severity: guardUnsure ? 'high' : 'medium', urgent: false,
        title: 'Separate observation recorded', reasons: ['guard_flag:other'],
      });
    }
    if (n.issues.some((i) => i.code === 'contradiction_no_issue_flag')) {
      out.push({
        caseKey: `contradiction`, kind: 'review', category: 'contradiction', checkKey: null, severity: 'medium', urgent: false,
        title: 'Answered "No issue" but marked Issue found / Not checked', reasons: ['validation:contradiction_no_issue_flag'],
      });
    }
  }

  if (n.submissionType === 'shift_update' && n.update) {
    const u = n.update;
    const catUrgent = !!u.outageCategory && rules.urgentOutageCategories.includes(u.outageCategory);
    if (u.attention === 'urgent_outage' || (u.attention === 'needs_attention' && catUrgent)) {
      out.push({
        caseKey: `${siteId}|update|${u.outageCategory ?? 'urgent'}`, kind: 'security', category: u.outageCategory && u.outageCategory !== 'none' ? u.outageCategory : 'other', checkKey: null,
        severity: 'urgent', urgent: true, title: 'Urgent / outage reported in a shift update', reasons: [`update:${u.attention}/${u.outageCategory}`],
      });
    } else if (u.attention === 'needs_attention' || u.kind === 'additional_issue') {
      out.push({
        caseKey: `${siteId}|update|${u.kind}`, kind: 'security', category: 'other', checkKey: null, severity: 'medium', urgent: false,
        title: 'Shift update needs management attention', reasons: [`update:${u.attention}/${u.kind}`],
      });
    }
    // Routine patrol / building status (e.g. arming) never create an exception.
  }

  if (n.submissionType === 'correction') {
    out.push({
      caseKey: `correction`, kind: 'review', category: 'correction_pending', checkKey: null, severity: 'low', urgent: false,
      title: 'Correction submitted — manager review required', reasons: ['submission_type:correction'],
    });
  }
  return out;
}
