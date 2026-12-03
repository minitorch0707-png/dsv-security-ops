/**
 * DSV Daily Shift Security Checklist — versioned form definition.
 *
 * This file is the single source of truth for:
 *  - the synthetic demo guard form (rendered by src/adapters/demo-intake),
 *  - the Microsoft Forms authoring kit (generated into m365/forms by scripts/generate-m365-kit.ts),
 *  - the SharePoint column mapping and the ingest normaliser (src/core/normalize.ts).
 *
 * Stable keys never change across form edits. A wording change bumps FORM_SCHEMA_VERSION's
 * patch number; a structural change (new/removed question or choice) bumps minor/major and
 * must ship with a mapping manifest update.
 */

export const FORM_SCHEMA_VERSION = '1.0.0';
export const FORM_SCHEMA_ID = 'dsv-daily-shift-checklist';
export const ATTESTATION_VERSION = 'ATT-1';

export const FORM_TITLE = 'DSV Daily Shift Security Checklist';
export const FORM_DESCRIPTION =
  "Complete the start-of-shift checklist for the shift you are reporting. Choose the actual status of each check. " +
  'Record any issue, action taken, and management notification. For an urgent situation, follow the site\'s existing ' +
  'escalation process immediately. Use the follow-up section for a later note or correction.';

export type Choice = { code: string; label: string };

export const SUBMISSION_TYPES: Choice[] = [
  { code: 'start_checklist', label: 'Start-of-shift checklist' },
  { code: 'shift_update', label: 'Add a shift update' },
  { code: 'correction', label: 'Correct a previous submission' },
];
export type SubmissionType = 'start_checklist' | 'shift_update' | 'correction';

export const SHIFT_TYPES: Choice[] = [
  { code: 'weekday_morning', label: 'Weekday morning' },
  { code: 'weekday_afternoon', label: 'Weekday afternoon' },
  { code: 'weekday_overnight', label: 'Weekday overnight' },
  { code: 'weekend_day', label: 'Weekend day' },
  { code: 'weekend_overnight', label: 'Weekend overnight' },
];
export type ShiftType = 'weekday_morning' | 'weekday_afternoon' | 'weekday_overnight' | 'weekend_day' | 'weekend_overnight';
export const SHIFT_TYPE_CODES = SHIFT_TYPES.map((s) => s.code) as ShiftType[];

/** Status copy and storage codes. The four values stay distinct everywhere. */
export const CHECK_STATUSES: Choice[] = [
  { code: 'good', label: 'Good' },
  { code: 'issue_found', label: 'Issue found' },
  { code: 'not_applicable', label: 'Not applicable' },
  { code: 'not_checked', label: 'Not checked' },
];
export type CheckStatus = 'good' | 'issue_found' | 'not_applicable' | 'not_checked';
export const CHECK_STATUS_HELP =
  'Good = checked and satisfactory. Issue found = checked and a problem exists. Not applicable = this check genuinely did not apply. ' +
  'Not checked = the check applied but was skipped or could not be finished.';

export type CheckDef = {
  key: string;
  label: string;
  /** Requirement preserved from the paper checklist; shown as question help. */
  help: string;
  /** Whether N/A is an allowed answer under the pilot policy (pending DSV confirmation). */
  allowsNotApplicable: boolean;
  /** Category used for routing and pattern grouping. */
  category: string;
};

export const CHECKS: CheckDef[] = [
  { key: 'perimeter_fence', label: 'Perimeter fence inspected', help: 'Check for damage or signs of a breach.', allowsNotApplicable: false, category: 'perimeter' },
  { key: 'loaded_trailer_security', label: 'Loaded trailers parked in the yard', help: 'Confirm they are secured with a seal or lock.', allowsNotApplicable: true, category: 'trailers' },
  { key: 'exterior_dock_doors', label: 'Exterior dock doors', help: 'Look for forced entry or damage.', allowsNotApplicable: false, category: 'doors' },
  { key: 'personnel_access_doors', label: 'Warehouse personnel access doors', help: 'Confirm doors are secure, locks and handles work, and doors close without assistance.', allowsNotApplicable: false, category: 'doors' },
  { key: 'cctv', label: 'CCTV feeds and cameras', help: 'Check visibility on guardhouse monitors and working condition.', allowsNotApplicable: false, category: 'cctv' },
  { key: 'truck_security', label: 'Truck cab and cargo doors', help: 'Confirm trucks are locked and secure, except when being loaded or unloaded. Use Not applicable only when no trucks are present or all are being loaded/unloaded.', allowsNotApplicable: true, category: 'trucks' },
  { key: 'unloaded_unattended_trailers', label: 'Unloaded or unattended trailers', help: 'Apply the site-approved procedure to trailers at the docks or parked elsewhere. Record freight or suspicious-package observations under that procedure. Unlocked trailers are expected to be empty.', allowsNotApplicable: true, category: 'trailers' },
  { key: 'facility_observations', label: 'Facility check', help: 'Record suspected unauthorized persons and suspiciously parked vehicles.', allowsNotApplicable: false, category: 'persons_vehicles' },
  { key: 'yard_and_barriers', label: 'Outside warehouse and yard', help: 'Record suspected unauthorized persons and suspiciously parked vehicles. Also check the building and physical barriers for new damage.', allowsNotApplicable: false, category: 'perimeter' },
  { key: 'exterior_lighting', label: 'Yard, exterior dock and parking-lot lights', help: 'Check that lights work. Report nonfunctioning lights to management promptly.', allowsNotApplicable: false, category: 'lighting' },
  { key: 'site_gates', label: 'Designated site gates', help: 'Check for visible damage or tampering. (Gate labels are configurable and must be confirmed before go-live.)', allowsNotApplicable: false, category: 'gates' },
];
export const CHECK_KEYS = CHECKS.map((c) => c.key);
export const checkByKey = (k: string) => CHECKS.find((c) => c.key === k);

export const URGENCY: Choice[] = [
  { code: 'routine', label: 'Routine follow-up' },
  { code: 'urgent', label: 'Urgent concern' },
  { code: 'outage', label: 'Current outage' },
  { code: 'unsure', label: 'Not sure — needs management review' },
];
export type Urgency = 'routine' | 'urgent' | 'outage' | 'unsure';

export const OUTAGE_CATEGORIES: Choice[] = [
  { code: 'none', label: 'None of these' },
  { code: 'cctv_outage', label: 'CCTV / camera outage' },
  { code: 'lighting_outage', label: 'Exterior lighting outage' },
  { code: 'gate_failure', label: 'Gate damage or failure' },
  { code: 'perimeter_breach', label: 'Perimeter breach / fence damage' },
  { code: 'access_door_failure', label: 'Access door or lock failure' },
  { code: 'other_outage', label: 'Other outage' },
];

export const ACTION_STATES: Choice[] = [
  { code: 'open', label: 'Open' },
  { code: 'in_progress', label: 'In progress' },
  { code: 'resolved', label: 'Resolved' },
  { code: 'unknown', label: 'Unknown' },
];

export const MGMT_NOTIFIED: Choice[] = [
  { code: 'yes', label: 'Yes' },
  { code: 'no', label: 'No' },
  { code: 'pending', label: 'Pending' },
];

export const UPDATE_KINDS: Choice[] = [
  { code: 'routine_patrol', label: 'Routine patrol note' },
  { code: 'building_status', label: 'Routine building status (e.g. armed/disarmed)' },
  { code: 'additional_issue', label: 'Additional issue' },
  { code: 'corrective_action', label: 'Corrective action / progress on an issue' },
  { code: 'handoff_note', label: 'Shift handoff note' },
];

export const UPDATE_ATTENTION: Choice[] = [
  { code: 'routine', label: 'Routine — no action needed' },
  { code: 'needs_attention', label: 'Needs management attention' },
  { code: 'urgent_outage', label: 'Urgent or current outage' },
];

export const ATTESTATION_TEXT = 'I confirm this entry reflects the checks I performed or the events I am reporting.';

export type QuestionType = 'choice' | 'multi_choice' | 'date' | 'text' | 'long_text' | 'attest';

export type Question = {
  key: string;
  section: SectionId;
  type: QuestionType;
  title: string;
  help?: string;
  required: boolean;
  choices?: Choice[];
  /** Simple per-question visibility for the demo renderer; Forms uses section branching instead. */
  showIf?: { key: string; in: string[] };
  /** Microsoft Forms implementation note for the authoring kit. */
  formsNote?: string;
  /** Machine format expected for free-text answers, if any. */
  format?: 'time_hhmm' | 'local_datetime' | 'report_ref';
  example?: string;
};

export type SectionId = 'A' | 'B' | 'C_flag' | 'C' | 'D' | 'E' | 'Z';

export type Section = { id: SectionId; title: string; description?: string; next: string };

export const SECTIONS: Section[] = [
  { id: 'A', title: 'Section A — Shift details', next: 'Branches on submission_type: start_checklist → B, shift_update → D, correction → E' },
  { id: 'B', title: 'Section B — Start-of-shift checks', description: CHECK_STATUS_HELP, next: 'C_flag' },
  { id: 'C_flag', title: 'Section C — Anything to record?', next: 'Branches on has_issue: yes → C, no → Z' },
  { id: 'C', title: 'Section C — Discrepancies and corrective actions', description: 'Use one labeled line per affected check. Example (fictional): "exterior_lighting: Pole L-9 near the north lot is dark; reported to supervisor by radio."', next: 'Z' },
  { id: 'D', title: 'Section D — Shift update / follow-up', description: 'Routine patrol notes, building status, additional issues, corrective actions, or handoff notes. An update never replaces a missing start-of-shift checklist.', next: 'Z' },
  { id: 'E', title: 'Section E — Correct a previous submission', description: 'Your earlier submission is kept. A manager reviews and applies the correction.', next: 'Z' },
  { id: 'Z', title: 'Attestation', next: 'Submit' },
];

const checkQuestions: Question[] = CHECKS.flatMap((c): Question[] => [
  {
    key: `check.${c.key}`,
    section: 'B',
    type: 'choice',
    title: c.label,
    help: c.help,
    required: true,
    choices: c.allowsNotApplicable ? CHECK_STATUSES : CHECK_STATUSES.filter((s) => s.code !== 'not_applicable'),
    formsNote: c.allowsNotApplicable
      ? 'Required single choice; four options in this order; no default.'
      : 'Required single choice; Not applicable omitted under pilot policy (confirm with DSV); no default.',
  },
]);

export const QUESTIONS: Question[] = [
  // ---- Section A
  { key: 'submission_type', section: 'A', type: 'choice', title: 'What are you submitting?', required: true, choices: SUBMISSION_TYPES, formsNote: 'Required single choice. Enable branching: each option goes to its own section.' },
  { key: 'shift_start_date', section: 'A', type: 'date', title: 'What date did this shift start?', help: 'For a shift that crossed midnight, choose the date it began.', required: true, formsNote: 'Required Date question.' },
  { key: 'shift_type', section: 'A', type: 'choice', title: 'Which shift are you reporting?', help: 'Weekend day is one 12-hour shift — choose it once.', required: true, choices: SHIFT_TYPES, formsNote: 'Required single choice, five options, in this order.' },
  // ---- Section B
  ...checkQuestions,
  { key: 'na_reasons', section: 'B', type: 'long_text', title: 'Reason for any "Not applicable" answer (if required by policy)', help: 'One line per check, e.g. "truck_security: no trucks on site".', required: false, formsNote: 'Optional long text.' },
  { key: 'check_notes', section: 'B', type: 'long_text', title: 'Optional notes (not an exception)', help: 'Leave blank if there is nothing to add. You do not need to write "all okay".', required: false, formsNote: 'Optional long text.' },
  // ---- Section C flag
  { key: 'has_issue', section: 'C_flag', type: 'choice', title: 'Is there an issue, outage, incomplete check, or follow-up to record?', required: true, choices: [{ code: 'yes', label: 'Yes' }, { code: 'no', label: 'No' }], formsNote: 'Required single choice with branching: Yes → Section C, No → Attestation.' },
  // ---- Section C details
  { key: 'affected_checks', section: 'C', type: 'multi_choice', title: 'Which check(s) does this affect?', required: true, choices: [...CHECKS.map((c) => ({ code: c.key, label: c.label })), { code: 'other', label: 'Other / separate observation' }], formsNote: 'Required, Multiple answers ON.' },
  { key: 'issue_details', section: 'C', type: 'long_text', title: 'What happened, and where?', help: 'One labeled line per affected check. Use approved location or asset references. Example (fictional): "exterior_lighting: Pole L-9, north lot, not lit."', required: true, example: 'exterior_lighting: Pole L-9, north lot, not lit.' },
  { key: 'observed_time', section: 'C', type: 'text', title: 'When was it observed? (optional, 24-hour HH:MM)', help: 'Leave blank if unknown. This is separate from your submission time.', required: false, format: 'time_hhmm', formsNote: 'Optional text with restriction note "HH:MM"; Forms cannot validate time natively.' },
  { key: 'urgency', section: 'C', type: 'choice', title: 'Is this a current outage or urgent concern?', required: true, choices: URGENCY },
  { key: 'outage_category', section: 'C', type: 'choice', title: 'If this is an outage, which kind?', required: true, choices: OUTAGE_CATEGORIES },
  { key: 'immediate_action', section: 'C', type: 'long_text', title: 'Immediate action taken', help: 'Write "none yet" if nothing has been done.', required: true },
  { key: 'action_state', section: 'C', type: 'choice', title: 'Current state of the issue', required: true, choices: ACTION_STATES },
  { key: 'management_notified', section: 'C', type: 'choice', title: 'Was management notified through the current process?', required: true, choices: MGMT_NOTIFIED },
  { key: 'notification_ref', section: 'C', type: 'text', title: 'Notification time, channel or reference (if known)', required: false },
  { key: 'skipped_explanation', section: 'C', type: 'long_text', title: 'If any check was Not checked, why?', required: false, help: 'Required by the ingest review if any check is Not checked.' },
  // ---- Section D update
  { key: 'update_kind', section: 'D', type: 'choice', title: 'What kind of update is this?', required: true, choices: UPDATE_KINDS },
  { key: 'source_report_ref', section: 'D', type: 'text', title: 'Report ID this update relates to (if known)', required: false, format: 'report_ref', help: 'e.g. DSV-BRA-20261203-01. Leave blank if unknown; it is linked by shift date and type.' },
  { key: 'update_text', section: 'D', type: 'long_text', title: 'What happened?', required: true },
  { key: 'update_event_local', section: 'D', type: 'text', title: 'Local date and time of the event, if known (YYYY-MM-DD HH:MM)', required: false, format: 'local_datetime', help: 'Use the actual date, including after midnight.' },
  { key: 'update_attention', section: 'D', type: 'choice', title: 'Does this need attention?', required: true, choices: UPDATE_ATTENTION },
  { key: 'update_outage_category', section: 'D', type: 'choice', title: 'If urgent or an outage, which kind?', required: false, choices: OUTAGE_CATEGORIES, showIf: { key: 'update_attention', in: ['urgent_outage', 'needs_attention'] } },
  { key: 'update_action_state', section: 'D', type: 'choice', title: 'Current state', required: false, choices: ACTION_STATES },
  // ---- Section E correction
  { key: 'correction_ref', section: 'E', type: 'text', title: 'Report ID or internal reference being corrected', required: true, format: 'report_ref' },
  { key: 'correction_reason', section: 'E', type: 'long_text', title: 'Reason for the correction', required: true },
  { key: 'correction_details', section: 'E', type: 'long_text', title: 'What should the record say?', required: true, help: 'e.g. "cctv should be Issue found, not Good" or "Shift was weekday afternoon".' },
  { key: 'corrected_shift_start_date', section: 'E', type: 'date', title: 'Corrected shift start date (only if the date was wrong)', required: false },
  { key: 'corrected_shift_type', section: 'E', type: 'choice', title: 'Corrected shift (only if the shift was wrong)', required: false, choices: SHIFT_TYPES },
  // ---- Attestation
  { key: 'attestation', section: 'Z', type: 'attest', title: ATTESTATION_TEXT, required: true, choices: [{ code: 'confirmed', label: 'I confirm' }], formsNote: 'Required single choice with one option "I confirm".' },
];

export const questionByKey = (k: string) => QUESTIONS.find((q) => q.key === k);

/** Section order the guard sees for each submission type. Used by the demo renderer and the Forms branching table. */
export function sectionPath(submissionType: SubmissionType | undefined, hasIssue: string | undefined): SectionId[] {
  if (submissionType === 'shift_update') return ['A', 'D', 'Z'];
  if (submissionType === 'correction') return ['A', 'E', 'Z'];
  if (submissionType === 'start_checklist') return hasIssue === 'yes' ? ['A', 'B', 'C_flag', 'C', 'Z'] : ['A', 'B', 'C_flag', 'Z'];
  return ['A'];
}

export const CONFIRMATION_MESSAGE =
  'Thank you — your response was submitted. Your report ID is available to managers in the DSV Security Operations repository. ' +
  'To add a later note or correct this entry, scan the same QR code and choose "Add a shift update" or "Correct a previous submission".';
