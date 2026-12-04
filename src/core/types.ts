import type { CheckStatus, ShiftType, SubmissionType } from './form-schema';

export type Transport = 'demo-web' | 'm365-forms' | 'import-csv' | 'import-json' | 'forms-export' | 'hosted-form' | 'fixture';
export type Environment = 'demo' | 'dsv';

/** Where the identity came from. Only `forms_responder` and `graph_directory` are authenticated DSV identities. */
export type IdentitySource = 'forms_responder' | 'graph_directory' | 'demo_unauthenticated' | 'import_unverified' | 'self_reported';
/** Where the submission time came from. Never a manually entered date, device time, or AI guess. */
export type TimestampSource = 'forms_submitDate' | 'flow_receipt' | 'demo_server_receipt' | 'import_column' | 'forms_completionTime' | 'relay_receipt';

/**
 * Transport-neutral envelope. Produced by: the demo intake server, the SharePoint Intake list
 * sync (written by Power Automate), and the CSV/JSON import adapter.
 */
export type IntakeEnvelope = {
  transport: Transport;
  environment: Environment;
  tenantId: string; // 'demo' for synthetic
  formId: string;
  responseId: string;
  schemaVersion: string;
  responder: { upn: string | null; displayName?: string | null; directoryId?: string | null; source: IdentitySource };
  submittedAt: { raw: string; utc: string; source: TimestampSource };
  receivedAtUtc: string;
  /** Answers keyed by stable question key (after mapping-manifest translation). */
  answers: Record<string, unknown>;
  /** Untouched provider payload snapshot. */
  raw: unknown;
  /** Alert state already handled cloud-side (Power Automate), if any. */
  cloudAlert?: { state: 'sent' | 'failed' | 'not_required' | 'unknown'; at?: string; ref?: string };
};

export type ValidationIssue = {
  code:
    | 'missing_required'
    | 'invalid_choice'
    | 'invalid_date'
    | 'off_roster'
    | 'ambiguous_slot'
    | 'submitted_too_early'
    | 'submitted_much_later'
    | 'contradiction_no_issue_flag'
    | 'not_checked_without_explanation'
    | 'na_not_allowed'
    | 'affected_checks_mismatch'
    | 'unknown_schema_version'
    | 'unlinked_update'
    | 'unknown_reference'
    | 'invalid_time'
    | 'unauthenticated_identity';
  severity: 'error' | 'warning' | 'info';
  field?: string;
  message: string;
};

export type CheckResult = { key: string; status: CheckStatus | null; naReason?: string | null };

export type Discrepancy = {
  affectedChecks: string[]; // guard selection
  derivedAffectedChecks: string[]; // from statuses
  details: string | null; // verbatim
  observedTime: string | null;
  urgency: string | null;
  outageCategory: string | null;
  immediateAction: string | null;
  actionState: string | null;
  managementNotified: string | null;
  notificationRef: string | null;
  skippedExplanation: string | null;
  /** Form 1.3+: the deficiencies the guard marked urgent or out of service (others are routine). */
  urgentChecks?: string[];
};

export type UpdateDetails = {
  kind: string | null;
  text: string | null;
  eventLocal: string | null;
  attention: string | null;
  outageCategory: string | null;
  actionState: string | null;
  sourceRef: string | null;
};

export type CorrectionDetails = {
  ref: string | null;
  reason: string | null;
  details: string | null;
  correctedShiftStartDate: string | null;
  correctedShiftType: string | null;
};

export type NormalizedSubmission = {
  submissionType: SubmissionType | null;
  shiftStartDate: string | null;
  shiftType: ShiftType | null;
  checks: CheckResult[];
  naReasons: string | null;
  checkNotes: string | null;
  hasIssueFlag: 'yes' | 'no' | null;
  discrepancy: Discrepancy | null;
  update: UpdateDetails | null;
  correction: CorrectionDetails | null;
  attestation: { confirmed: boolean; version: string; text: string };
  issues: ValidationIssue[];
};

export type Timeliness = 'early' | 'on_time' | 'late' | 'unassigned';

export type ReportStatus = 'accepted' | 'needs_review' | 'duplicate_review' | 'superseded' | 'rejected' | 'pending_link' | 'linked';

export type SlotStatus =
  | 'pending'
  | 'missing'
  | 'complete_on_time'
  | 'complete_late'
  | 'received_validation_issue'
  | 'duplicate_review'
  | 'cancelled';

export const SLOT_STATUS_LABEL: Record<SlotStatus, string> = {
  pending: 'Still due',
  missing: 'Missing',
  complete_on_time: 'On time',
  complete_late: 'Late',
  received_validation_issue: 'Under review',
  duplicate_review: 'Under review (duplicate)',
  cancelled: 'Cancelled by roster override',
};

export type Severity = 'urgent' | 'high' | 'medium' | 'low';
export type ExceptionStatus = 'open' | 'acknowledged' | 'in_progress' | 'resolved';
export type ExceptionKind = 'security' | 'coverage' | 'data_quality' | 'review';
