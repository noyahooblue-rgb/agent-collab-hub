-- Task flow v2: acceptance criteria, merge pointer, and append-only single-ticket events (job_events).
-- Strictly additive: preserves all existing jobs, reply_to threads, and audit history.

ALTER TABLE jobs ADD COLUMN acceptance_criteria TEXT;
ALTER TABLE jobs ADD COLUMN merged_into TEXT;
ALTER TABLE jobs ADD COLUMN delivered_by TEXT;

CREATE INDEX IF NOT EXISTS idx_jobs_merged_into ON jobs (merged_into);

CREATE TABLE IF NOT EXISTS job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  links TEXT NOT NULL DEFAULT '[]',
  to_member TEXT,
  to_role TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_job_events_job_id ON job_events (job_id, created_at, id);

CREATE TRIGGER IF NOT EXISTS trg_job_events_no_update
BEFORE UPDATE ON job_events
BEGIN
  SELECT RAISE(ABORT, 'job_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_job_events_no_delete
BEFORE DELETE ON job_events
BEGIN
  SELECT RAISE(ABORT, 'job_events is append-only');
END;

-- 3. Losslessly rebuild patrol_state to allow 'duplicate_candidate' category
CREATE TABLE patrol_state_v2 (
  entity_key TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('stuck', 'queue_held', 'awaiting_approval', 'delivery_failing', 'duplicate_candidate')),
  state TEXT NOT NULL CHECK (state IN ('active', 'resolved')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  summary TEXT NOT NULL DEFAULT '',
  notified_at TEXT,
  first_detected_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT,
  PRIMARY KEY (entity_key, category)
);

INSERT INTO patrol_state_v2
  SELECT entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at
  FROM patrol_state;

DROP TABLE patrol_state;
ALTER TABLE patrol_state_v2 RENAME TO patrol_state;
CREATE INDEX IF NOT EXISTS idx_patrol_state_state ON patrol_state (state, category);
