import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// node:sqlite is built into Node >= 22.13 and into Electron 45 (Node 24). Loading it via
// require keeps bundlers from trying to resolve it and avoids any native-module ABI rebuild.
const req = createRequire(path.join(process.cwd(), 'noop.js')); // base path is irrelevant for a builtin
type SqliteMod = typeof import('node:sqlite');
const { DatabaseSync } = req('node:sqlite') as SqliteMod;
export type DB = InstanceType<SqliteMod['DatabaseSync']>;

/**
 * Forward-only migrations. Each runs once inside a transaction and is recorded in
 * schema_migrations. Never edit a shipped migration: add a new one. Migrations must preserve
 * settings, publications (snapshots), outbox and lease state.
 */
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'initial',
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE worker_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE intake_records (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL,
  transport TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  response_id TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  responder_upn TEXT,
  responder_name TEXT,
  responder_directory_id TEXT,
  identity_source TEXT NOT NULL,
  submitted_at_utc TEXT NOT NULL,
  submitted_at_raw TEXT NOT NULL,
  submitted_at_source TEXT NOT NULL,
  received_at_utc TEXT NOT NULL,
  ingested_at_utc TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  validation_state TEXT NOT NULL,
  validation_issues_json TEXT NOT NULL,
  cloud_alert_json TEXT,
  delivery_count INTEGER NOT NULL DEFAULT 1,
  last_delivery_utc TEXT NOT NULL
);

CREATE TABLE shift_reports (
  id TEXT PRIMARY KEY,
  display_id TEXT NOT NULL UNIQUE,
  intake_id TEXT NOT NULL REFERENCES intake_records(id),
  kind TEXT NOT NULL,                 -- start_checklist | shift_update | correction
  site_id TEXT NOT NULL,
  slot_key TEXT,                      -- assigned slot (start) or related slot (update/correction)
  parent_report_id TEXT REFERENCES shift_reports(id),
  shift_type TEXT,
  shift_start_date TEXT,
  service_date TEXT,
  week_start TEXT,
  submitted_at_utc TEXT NOT NULL,
  received_at_utc TEXT NOT NULL,
  timeliness TEXT NOT NULL,
  status TEXT NOT NULL,
  status_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  normalized_json TEXT NOT NULL,
  responder_upn TEXT,
  responder_name TEXT,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX ix_reports_slot ON shift_reports(slot_key);
CREATE INDEX ix_reports_service ON shift_reports(service_date);
CREATE INDEX ix_reports_week ON shift_reports(week_start);

CREATE TABLE report_revisions (
  report_id TEXT NOT NULL REFERENCES shift_reports(id),
  revision INTEGER NOT NULL,
  slot_key TEXT,
  normalized_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at_utc TEXT NOT NULL,
  reason TEXT NOT NULL,
  source_report_id TEXT,
  PRIMARY KEY (report_id, revision)
);

CREATE TABLE check_results (
  report_id TEXT NOT NULL REFERENCES shift_reports(id),
  check_key TEXT NOT NULL,
  status TEXT,
  PRIMARY KEY (report_id, check_key)
);

CREATE TABLE slot_collisions (
  slot_key TEXT PRIMARY KEY,
  state TEXT NOT NULL,                -- open | resolved
  canonical_report_id TEXT,
  rationale TEXT,
  resolved_by TEXT,
  resolved_at_utc TEXT,
  created_at_utc TEXT NOT NULL
);

CREATE TABLE exceptions (
  id TEXT PRIMARY KEY,
  display_id TEXT NOT NULL UNIQUE,
  case_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  check_key TEXT,
  severity TEXT NOT NULL,
  urgent INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  owner TEXT,
  due_date TEXT,
  first_report_id TEXT,
  slot_key TEXT,
  first_seen_utc TEXT NOT NULL,
  last_seen_utc TEXT NOT NULL,
  acknowledged_by TEXT, acknowledged_at_utc TEXT,
  resolved_by TEXT, resolved_at_utc TEXT, resolution_note TEXT, resolution_evidence TEXT,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX ix_exc_case ON exceptions(case_key, status);

CREATE TABLE exception_occurrences (
  exception_id TEXT NOT NULL REFERENCES exceptions(id),
  report_id TEXT,
  intake_id TEXT,
  slot_key TEXT,
  occurred_utc TEXT NOT NULL,
  reasons_json TEXT NOT NULL,
  PRIMARY KEY (exception_id, report_id, slot_key)
);

CREATE TABLE exception_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exception_id TEXT NOT NULL REFERENCES exceptions(id),
  at_utc TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT
);

CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  notification_key TEXT NOT NULL UNIQUE,
  exception_id TEXT,
  channel TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL,                -- queued | sending | delivered | failed | uncertain | delivered_by_flow | disabled
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_utc TEXT,
  last_error TEXT,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);

CREATE TABLE publications (
  id TEXT PRIMARY KEY,
  summary_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  cadence TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  revision INTEGER NOT NULL,
  input_hash TEXT NOT NULL,
  generated_at_utc TEXT NOT NULL,
  data_cutoff_utc TEXT NOT NULL,
  state TEXT NOT NULL,                -- published | published_stale | degraded_draft | preview
  trigger TEXT NOT NULL,              -- scheduled | manual | catch_up | revision
  mode TEXT NOT NULL,                 -- deterministic | ollama
  model_json TEXT,
  snapshot_json TEXT NOT NULL,
  facts_json TEXT NOT NULL,
  narrative_json TEXT NOT NULL,
  html TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (site_id, cadence, period_start, revision)
);

CREATE TABLE leases (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  expires_at_utc TEXT NOT NULL,
  acquired_at_utc TEXT NOT NULL
);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_utc TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json TEXT
);

CREATE TABLE legacy_bundles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  period_start TEXT, period_end TEXT,
  coverage TEXT,
  location_ref TEXT,
  flags_json TEXT NOT NULL,
  notes TEXT,
  added_at_utc TEXT NOT NULL
);
`,
  },
  {
    id: 2,
    name: 'audit_form_files',
    sql: `
-- Which shift forms have been written to the audit folder (PDF + JSON), and at which revision.
CREATE TABLE form_files (
  report_id TEXT PRIMARY KEY REFERENCES shift_reports(id),
  revision INTEGER NOT NULL,
  pdf_path TEXT,
  json_path TEXT NOT NULL,
  saved_at_utc TEXT NOT NULL
);
`,
  },
  {
    id: 3,
    name: 'shared_actions',
    sql: `
-- Follow-up actions shared with the other paired computers through the form service.
-- origin: local (done on this computer) | remote (done on another one).
-- state: pending (local, not yet sent) | sent | waiting (remote, its item has not arrived here yet) | applied | skipped
CREATE TABLE shared_actions (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  seq INTEGER,
  body_json TEXT NOT NULL,
  state TEXT NOT NULL,
  detail TEXT,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
`,
  },
];

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  if (file !== ':memory:') {
    try { fs.chmodSync(file, 0o600); } catch { /* best effort on Windows */ }
  }
  return db;
}

export function migrate(db: DB) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at_utc TEXT NOT NULL)');
  const done = new Set((db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    tx(db, () => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, name, applied_at_utc) VALUES (?, ?, ?)').run(m.id, m.name, new Date().toISOString());
    });
  }
}

/** Serialised write transaction (BEGIN IMMEDIATE takes the write lock up front: no lost updates between processes). */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const nowIso = () => new Date().toISOString();
