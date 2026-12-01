-- agent-collab-hub slice 3 migration: patrol deduplication state & webhook health
-- Matches docs/design.md §3 and §6

CREATE TABLE IF NOT EXISTS patrol_state (
  entity_key TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('stuck', 'queue_held', 'awaiting_approval', 'delivery_failing')),
  state TEXT NOT NULL CHECK (state IN ('active', 'resolved')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  summary TEXT NOT NULL DEFAULT '',
  notified_at TEXT,
  first_detected_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT,
  PRIMARY KEY (entity_key, category)
);

CREATE INDEX IF NOT EXISTS idx_patrol_state_state ON patrol_state (state, category);

CREATE TABLE IF NOT EXISTS webhook_health (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_failure_at TEXT,
  last_success_at TEXT,
  updated_at TEXT NOT NULL
);
