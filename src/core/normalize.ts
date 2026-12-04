import { DateTime } from 'luxon';
import {
  ATTESTATION_TEXT, ATTESTATION_VERSION, CHECKS, FORM_SCHEMA_VERSION, ALL_QUESTIONS, expandShiftEndAnswers, sectionPath,
  type CheckStatus, type ShiftType, type SubmissionType,
} from './form-schema';
import type { SiteConfig } from './config';
import { findSlotsByStart, type Slot } from './roster';
import type { CheckResult, IntakeEnvelope, NormalizedSubmission, Timeliness, ValidationIssue } from './types';

const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s.length ? s : null;
};

const arr = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  const s = str(v);
  if (!s) return [];
  // Microsoft Forms returns multi-select answers as a JSON array string, e.g. '["a","b"]'.
  if (s.startsWith('[')) {
    try { const p = JSON.parse(s); if (Array.isArray(p)) return p.map(String); } catch { /* fallthrough */ }
  }
  return s.split(';').map((x) => x.trim()).filter(Boolean);
};

/** Accepts only unambiguous YYYY-MM-DD (Forms date answers are normalised to this by the flow). */
export function strictDate(v: unknown): string | null {
  const s = str(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = DateTime.fromISO(s, { zone: 'UTC' });
  return d.isValid && d.toISODate() === s ? s : null;
}

function choiceCodes(key: string): string[] {
  return ALL_QUESTIONS.find((q) => q.key === key)?.choices?.map((c) => c.code) ?? [];
}

/**
 * Normalise a submission against the versioned schema. Never throws for bad guard input:
 * problems become ValidationIssues so the original is preserved and routed for review.
 */
export function normalizeAnswers(env: IntakeEnvelope): NormalizedSubmission {
  // End-of-shift answers (form 1.2) are expanded into the archive's long-standing fields; 1.1 answers pass through.
  const a = expandShiftEndAnswers(env.answers) as IntakeEnvelope['answers'];
  const issues: ValidationIssue[] = [];
  if (env.schemaVersion.split('.')[0] !== FORM_SCHEMA_VERSION.split('.')[0]) {
    issues.push({ code: 'unknown_schema_version', severity: 'error', message: `Schema ${env.schemaVersion} is not compatible with ${FORM_SCHEMA_VERSION}` });
  }
  if (env.responder.source === 'demo_unauthenticated') {
    issues.push({ code: 'unauthenticated_identity', severity: 'info', message: 'Synthetic demo submission — identity is not an authenticated DSV account.' });
  } else if (env.responder.source === 'self_reported') {
    issues.push({ code: 'unauthenticated_identity', severity: 'info', message: 'Guard name is self-reported (the form allows anyone with the link to respond).' });
  } else if (env.responder.source === 'import_unverified' || !env.responder.upn) {
    issues.push({ code: 'unauthenticated_identity', severity: 'warning', message: 'Responder identity not verified by Microsoft 365 sign-in.' });
  }

  const pick = (key: string, required: boolean): string | null => {
    const v = str(a[key]);
    const codes = choiceCodes(key);
    if (v === null) {
      if (required) issues.push({ code: 'missing_required', severity: 'error', field: key, message: `Missing required answer: ${key}` });
      return null;
    }
    if (codes.length && !codes.includes(v)) {
      issues.push({ code: 'invalid_choice', severity: 'error', field: key, message: `Unrecognised value for ${key}` });
      return null;
    }
    return v;
  };

  const submissionType = pick('submission_type', true) as SubmissionType | null;
  const rawDate = str(a['shift_start_date']);
  const shiftStartDate = strictDate(rawDate);
  if (!rawDate) issues.push({ code: 'missing_required', severity: 'error', field: 'shift_start_date', message: 'Missing shift start date' });
  else if (!shiftStartDate) issues.push({ code: 'invalid_date', severity: 'error', field: 'shift_start_date', message: 'Shift start date is not a valid YYYY-MM-DD date' });
  const shiftType = pick('shift_type', true) as ShiftType | null;

  const path = sectionPath(submissionType ?? undefined, str(a['has_issue']) ?? undefined);
  const inPath = (section: string) => path.includes(section as never);

  let checks: CheckResult[] = [];
  let hasIssueFlag: 'yes' | 'no' | null = null;
  let discrepancy: NormalizedSubmission['discrepancy'] = null;
  let update: NormalizedSubmission['update'] = null;
  let correction: NormalizedSubmission['correction'] = null;

  if (submissionType === 'start_checklist') {
    checks = CHECKS.map((c) => {
      const v = str(a[`check.${c.key}`]);
      const allowed = ['good', 'issue_found', 'not_applicable', 'not_checked'];
      if (v === null) {
        issues.push({ code: 'missing_required', severity: 'error', field: `check.${c.key}`, message: `No status recorded for ${c.label}` });
        return { key: c.key, status: null };
      }
      if (!allowed.includes(v)) {
        issues.push({ code: 'invalid_choice', severity: 'error', field: `check.${c.key}`, message: `Unrecognised status for ${c.label}` });
        return { key: c.key, status: null };
      }
      if (v === 'not_applicable' && !c.allowsNotApplicable) {
        issues.push({ code: 'na_not_allowed', severity: 'warning', field: `check.${c.key}`, message: `Not applicable is not an approved answer for ${c.label}` });
      }
      return { key: c.key, status: v as CheckStatus };
    });
    hasIssueFlag = pick('has_issue', true) as 'yes' | 'no' | null;
    const derived = checks.filter((c) => c.status === 'issue_found' || c.status === 'not_checked').map((c) => c.key);
    if (hasIssueFlag === 'no' && derived.length) {
      issues.push({ code: 'contradiction_no_issue_flag', severity: 'warning', field: 'has_issue', message: `Guard answered "No" to the issue question but marked ${derived.length} check(s) Issue found or Not checked.` });
    }
    if (inPath('C') || derived.length) {
      const sel = arr(a['affected_checks']);
      discrepancy = {
        affectedChecks: sel,
        derivedAffectedChecks: derived,
        details: str(a['issue_details']),
        observedTime: str(a['observed_time']),
        urgency: inPath('C') ? pick('urgency', true) : str(a['urgency']),
        outageCategory: inPath('C') ? pick('outage_category', true) : str(a['outage_category']),
        immediateAction: str(a['immediate_action']),
        actionState: inPath('C') ? pick('action_state', true) : null,
        managementNotified: inPath('C') ? pick('management_notified', true) : null,
        notificationRef: str(a['notification_ref']),
        skippedExplanation: str(a['skipped_explanation']),
        ...(a['urgent_checks'] !== undefined ? { urgentChecks: arr(a['urgent_checks']) } : {}),
      };
      if (inPath('C')) {
        if (!discrepancy.details) issues.push({ code: 'missing_required', severity: 'error', field: 'issue_details', message: 'Issue details missing' });
        if (!discrepancy.immediateAction) issues.push({ code: 'missing_required', severity: 'error', field: 'immediate_action', message: 'Immediate action missing' });
        const issueChecks = checks.filter((c) => c.status === 'issue_found').map((c) => c.key);
        const missingSel = issueChecks.filter((k) => !sel.includes(k));
        if (missingSel.length) issues.push({ code: 'affected_checks_mismatch', severity: 'info', field: 'affected_checks', message: `Checks marked Issue found but not selected as affected: ${missingSel.join(', ')}` });
        if (discrepancy.observedTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(discrepancy.observedTime)) {
          issues.push({ code: 'invalid_time', severity: 'info', field: 'observed_time', message: 'Observed time is not HH:MM; kept verbatim' });
        }
      }
      if (checks.some((c) => c.status === 'not_checked') && !discrepancy.skippedExplanation) {
        issues.push({ code: 'not_checked_without_explanation', severity: 'warning', field: 'skipped_explanation', message: 'A check was marked Not checked without an explanation.' });
      }
    }
  } else if (submissionType === 'shift_update') {
    update = {
      kind: pick('update_kind', true),
      text: str(a['update_text']),
      eventLocal: str(a['update_event_local']),
      attention: pick('update_attention', true),
      outageCategory: str(a['update_outage_category']),
      actionState: str(a['update_action_state']),
      sourceRef: str(a['source_report_ref']),
    };
    if (!update.text) issues.push({ code: 'missing_required', severity: 'error', field: 'update_text', message: 'Update text missing' });
  } else if (submissionType === 'correction') {
    correction = {
      ref: str(a['correction_ref']),
      reason: str(a['correction_reason']),
      details: str(a['correction_details']),
      correctedShiftStartDate: strictDate(a['corrected_shift_start_date']),
      correctedShiftType: str(a['corrected_shift_type']),
    };
    if (!correction.ref) issues.push({ code: 'missing_required', severity: 'error', field: 'correction_ref', message: 'Correction must reference the earlier report ID' });
    if (!correction.reason) issues.push({ code: 'missing_required', severity: 'error', field: 'correction_reason', message: 'Correction reason missing' });
  }

  const att = str(a['attestation']);
  if (att !== 'confirmed') issues.push({ code: 'missing_required', severity: 'error', field: 'attestation', message: 'Attestation not confirmed' });

  return {
    submissionType,
    shiftStartDate,
    shiftType,
    checks,
    naReasons: str(a['na_reasons']),
    checkNotes: str(a['check_notes']),
    hasIssueFlag,
    discrepancy,
    update,
    correction,
    attestation: { confirmed: att === 'confirmed', version: ATTESTATION_VERSION, text: ATTESTATION_TEXT },
    issues,
  };
}

export type SlotMatch = { slot: Slot | null; candidates: Slot[]; timeliness: Timeliness; issues: ValidationIssue[] };

/** Match a submission to its scheduled slot by guard-declared start date + shift type, then judge timeliness. */
export function matchSlot(cfg: SiteConfig, n: NormalizedSubmission, submittedUtc: string): SlotMatch {
  const issues: ValidationIssue[] = [];
  if (!n.shiftStartDate || !n.shiftType) return { slot: null, candidates: [], timeliness: 'unassigned', issues };
  const candidates = findSlotsByStart(cfg, n.shiftStartDate, n.shiftType);
  if (candidates.length === 0) {
    issues.push({ code: 'off_roster', severity: 'error', field: 'shift_type', message: `No ${n.shiftType} shift is rostered to start on ${n.shiftStartDate}.` });
    return { slot: null, candidates, timeliness: 'unassigned', issues };
  }
  if (candidates.length > 1) {
    issues.push({ code: 'ambiguous_slot', severity: 'error', message: `More than one ${n.shiftType} shift starts on ${n.shiftStartDate}; manager must choose.` });
    return { slot: null, candidates, timeliness: 'unassigned', issues };
  }
  const slot = candidates[0];
  const sub = DateTime.fromISO(submittedUtc, { zone: 'utc' });
  const start = DateTime.fromISO(slot.startUtc);
  let timeliness: Timeliness = 'on_time';
  if (sub < DateTime.fromISO(slot.earliestOnTimeUtc)) timeliness = 'early';
  else if (sub > DateTime.fromISO(slot.dueUtc)) timeliness = 'late';
  const hoursFromStart = sub.diff(start, 'hours').hours;
  if (n.submissionType === 'start_checklist') {
    if (hoursFromStart < -cfg.grace.reviewIfEarlierThanHours) {
      issues.push({ code: 'submitted_too_early', severity: 'error', message: `Submitted ${Math.round(-hoursFromStart)}h before the shift starts — check the date.` });
    }
    if (hoursFromStart > cfg.grace.reviewIfLaterThanHours) {
      issues.push({ code: 'submitted_much_later', severity: 'warning', message: `Submitted ${Math.round(hoursFromStart)}h after the shift started — kept on the scheduled shift and week.` });
    }
  }
  return { slot, candidates, timeliness, issues };
}
