# Architecture

```
 Guard phone ──QR──▶ Microsoft Forms (DSV sign-in, Record name ON)
                         │  supported trigger
                         ▼
                  Power Automate intake flow ──urgent rule──▶ Teams standard channel (alert)
                         │  idempotent create (IdempotencyKey unique)
                         ▼
                  SharePoint "DSV Shift Intake" (append-only, restricted)
                         │  Graph listItem delta (worker, certificate, Sites.Selected)
                         ▼
   ┌──────────── worker (headless, Task Scheduler) ───────────┐       desktop (Electron, PKCE)
   │ sync → ingest (idempotent) → rules → coverage → outbox   │◀────▶ same core + SQLite, role-gated IPC
   │ → weekly publication (lease, input hash, revisions)      │
   │ → heartbeat (local + SharePoint WorkerStatus)            │
   └──────────────── SQLite (per environment) ─────────────────┘
                         │ optional, loopback only
                         ▼
                  Ollama qwen3:4b (rephrases deterministic highlights; validated; fallback)
```

## Key decisions
| Decision | Why |
|---|---|
| **Forms → Power Automate → SharePoint** for intake and urgent alerts | Uses supported connectors and the DSV identity; alerts work with every desktop closed; no custom public endpoint. |
| **One form schema** (`src/core/form-schema.ts`) drives the demo form, the normaliser, the Forms authoring guide, the mapping manifest and the flow's urgent expression (`npm run kit`) | Prevents drift between what guards see, what the flow alerts on, and what the engine counts. |
| **Stable keys and codes**; Forms labels are translated at ingest | Question wording can change without breaking history; the flow stays a thin mapper. |
| **Slot model** (`BRA\|serviceDate\|shift\|instance`) from a versioned roster with DST handling | Coverage has an explicit expected denominator (19 per normal week); overnights attribute deterministically. |
| **Idempotency key** `tenant\|form\|response` everywhere | Retries, replays and double deliveries never duplicate records, alerts or publications. |
| **Collisions are preserved**, never overwritten | A second response for one slot goes to `duplicate_review`, does not raise completion counts, and is resolved with a recorded rationale. |
| **Updates/corrections never fill a slot**; corrections create revisions | Matches the audit requirement; the original stays retrievable. |
| **Frozen snapshot + input hash** for publication | The same input produces `unchanged`; a late report produces a traceable new revision. |
| **Leases** (`publish:BRA:weekly:<period>`) in SQLite, plus a SharePoint ETag lease for multi-host | Only one publisher wins, even with an overlapping desktop and worker. |
| **Notification outbox** with `delivered / failed / uncertain` states | An uncertain delivery is reconciled by a person, never retried blindly. |
| **`node:sqlite`** (built into Node 22.5+/Electron's Node 24) instead of better-sqlite3 | No native ABI rebuilds for Electron/Windows/macOS arm64; same driver in worker, desktop and tests. WAL mode, `BEGIN IMMEDIATE` transactions, file mode 600. |
| **Deterministic facts; AI only rephrases** | Counts, IDs, tables and links are rendered in code. The model may reword the ≤3 highlights in the same order with the same IDs and numbers, or it is discarded. |
| **Per-environment data folders** (`environments/demo`, `environments/dsv`) | Demo data can never leak into DSV reports; the DSV environment refuses the demo source and example roster for publication. |

## Data model (SQLite, migration 1)
`intake_records` (original envelope, raw JSON, delivery count) → `shift_reports` (normalised, slot, status, timeliness) → `report_revisions`, `check_results`, `slot_collisions` → `exceptions` (+ `exception_occurrences`, `exception_events`) → `notification_outbox` → `publications` (snapshot JSON, input hash, HTML, mode, revision). Also `leases`, `worker_state`, `settings`, `audit_events` and `legacy_bundles`. Migrations are forward-only and keep settings, snapshots, queue and lease state (covered by tests).

## Time
Site zone `America/Toronto`. UTC instants are stored separately from local service dates. A skipped DST hour moves forward and a repeated hour takes the first occurrence; both are flagged. Shift durations are wall-clock, so DST nights are 1 h longer or shorter in real time.

## Desktop security
`contextIsolation`, `sandbox`, no `nodeIntegration`; one IPC channel (`dsv:api`) with a sender-frame check and per-method role checks (viewer/manager/admin); CSP; `window.open` denied; navigation pinned; briefing HTML rendered in a sandboxed `srcdoc` iframe. Deep links use `dsvops://`.
