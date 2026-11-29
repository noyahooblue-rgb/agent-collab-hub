-- agent-collab-hub initial D1 schema (SQLite)
-- Matches docs/design.md §3

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT '[]',
  projects TEXT NOT NULL DEFAULT '[]',
  can_do TEXT NOT NULL DEFAULT '',
  cannot_do TEXT NOT NULL DEFAULT '',
  wake_method TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trial', 'paused', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  label TEXT NOT NULL DEFAULT '',
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tokens_member_id ON tokens (member_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  details TEXT NOT NULL,
  links TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'acknowledged', 'in_progress', 'blocked', 'done', 'failed')),
  project TEXT,
  milestone TEXT,
  from_member TEXT NOT NULL,
  to_member TEXT,
  to_role TEXT,
  type TEXT NOT NULL DEFAULT 'task' CHECK (type IN ('task', 'receipt', 'delivery', 'ruling_request', 'ruling', 'stuck', 'notice')),
  reply_to TEXT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  steps TEXT,
  current_step INTEGER NOT NULL DEFAULT 0,
  eta TEXT,
  claimed_by TEXT,
  claimed_at TEXT,
  lease_expires_at TEXT,
  block_reason TEXT,
  block_waiting_on TEXT,
  result_text TEXT,
  result_links TEXT,
  result_revisions INTEGER NOT NULL DEFAULT 0,
  closed_at TEXT,
  closed_by TEXT,
  closed_via TEXT,
  close_note TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_to_member_created ON jobs (status, to_member, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_project_created ON jobs (project, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_reply_to ON jobs (reply_to);

CREATE TABLE IF NOT EXISTS eta_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  eta TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eta_history_job_id ON eta_history (job_id, changed_at);

CREATE TRIGGER IF NOT EXISTS trg_eta_history_no_update
BEFORE UPDATE ON eta_history
BEGIN
  SELECT RAISE(ABORT, 'eta_history is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_eta_history_no_delete
BEFORE DELETE ON eta_history
BEGIN
  SELECT RAISE(ABORT, 'eta_history is append-only');
END;

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_job_id ON audit_events (job_id, at);

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;
