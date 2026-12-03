# Data mapping

| Stage | Identifier | Source of truth |
|---|---|---|
| Forms question | `formsQuestionId` (tenant), captured in `m365/forms/mapping-manifest.v1.json` | Microsoft Forms |
| Stable key | e.g. `check.cctv`, `shift_start_date` | `src/core/form-schema.ts` |
| Intake item | `IdempotencyKey = tenantId\|formId\|responseId` | SharePoint *DSV Shift Intake* |
| Answer value | Forms **label**, stored in `AnswersJson`; translated to a **code** at ingest (`toCode`) | schema choices |
| Shift slot | `BRA\|YYYY-MM-DD\|<shift>\|<instance>` | roster version |
| Report | `DSV-BRA-YYYYMMDD-01/02/03/WN/WD` (`-X2` duplicate claimant, `-U1` update, `-C1` correction, `DSV-BRA-INTAKE-xxxx` unassigned) | local DB / *DSV Shift Reports* |
| Exception | `DSV-BRA-EX-YYYYMMDD-NNN` | local DB / *DSV Security Exceptions* |
| Briefing | `DSV-BRA-W-<week start>` / `DSV-BRA-D-<date>` + revision | local DB / *DSV Security Briefings* |

Timestamps: `submittedAt.utc` with provenance (`forms_submitDate`, `flow_receipt`, `import_column`, `demo_server_receipt`), `receivedAtUtc` separately. Local service dates are site-time strings, never derived from the UTC date alone.

Check statuses: `good`, `issue_found`, `not_applicable` (only where allowed), `not_checked`. A received checklist with a `not_checked` item counts as **received**, with the inspection shown as **incomplete**.
