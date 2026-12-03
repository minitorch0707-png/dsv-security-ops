# Operator runbook

Roles: **viewer** (read, export), **manager** (exceptions, review queue, publication overrides), **admin** (settings, roster, environment).

## Daily
- **Overview.** Open urgent cases, missing or late shifts, and the review queue. Act on red items first.
- **Exceptions.** Acknowledge urgent cases (the reminder fires after 60 minutes), assign an owner and due date, and resolve with a note. Every action is kept in the case history.
- **Review queue.**
  - *Duplicate claim*: two responses for one slot. Pick the canonical one and give a rationale; the other is kept as a linked duplicate.
  - *Needs review*: an ambiguous or off-roster date. Use *Assign / accept*.
  - *Correction*: use *Apply correction* to create a new revision. The original is kept.

## Late entry
A guard who could not submit (no signal, Forms outage) submits later with the **original shift start date**. The report fills its original slot as **late**. If the week's briefing was already published, the next cycle publishes a new revision automatically.

## Missed-event reconciliation (Forms ↔ SharePoint)
Weekly, or after any flow failure alert:
1. Forms → Responses → *Open in Excel*. List the response IDs for the period.
2. Compare them with the *DSV Shift Intake* list (view *By submitted time*).
3. Resubmit any missing response's failed flow run (Power Automate → run history → *Resubmit*). The idempotency key prevents duplicates.
4. In the desktop, use *Sync & run now* (Overview) and confirm that the coverage and briefing revisions follow.

## Alert delivery problems
- **Failed.** The outbox retries with backoff. Check the channel and the flow connection.
- **Uncertain** (a timeout after sending): **check the Teams channel first**. If the alert is there, use *Mark delivered*; if it is not, use *Retry*. Never re-send blindly. Both actions need a note and are audited.
- **Cloud alert failed** (Intake list view *Alert failures*): post manually per the site escalation process, then fix the flow.

## Roster changes (admin)
The roster is versioned (`R<year>-<n>`). To change shift times:
1. Add a **new roster version** with `effectiveFrom` = the first affected service date. Do not edit past versions; history must keep its original denominators.
2. Run `--worker --env dsv roster-check --from <date> --to <date+28>`. It must report no gaps or overlaps.
3. Holidays, cancellations and extra shifts are **overrides** on a service date (cancel / modify / add with a reason). There is no automatic holiday closure.
4. Set `exampleTimes: false` only after DSV confirms the times. Until then the DSV environment refuses to publish.

## Publication
- The weekly briefing publishes automatically after Monday 13:00 site time.
- **Held (stale sync).** Fix sync, then *Sync & run now*. If DSV accepts publishing anyway, use *Manager-approved stale publication* on Reports with a reason. The briefing is labelled as such and audited.
- **Regenerate.** This is safe at any time: unchanged input gives `unchanged`; changed input gives a new revision with the reason.

## Audit retrieval
Reports → *Export week audit scope (CSV)* for a week, or `--worker --env dsv export-audit --from … --to … --out …`. Record pages print or export individually. CSV cells are protected against formula injection.

## Outage of the local host
Intake, SharePoint storage and urgent alerts continue in Microsoft 365. The heartbeat watchdog alerts the owners. On recovery the worker catches up automatically (see WORKER.md).
