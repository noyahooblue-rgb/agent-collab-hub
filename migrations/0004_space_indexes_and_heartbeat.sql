-- agent-collab-hub migration 0004: space indexes & patrol heartbeat
-- Matches docs/space-design.md §4 and §8

ALTER TABLE webhook_health ADD COLUMN last_patrol_at TEXT;

CREATE INDEX IF NOT EXISTS idx_jobs_status_updated
  ON jobs (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_jobs_status_closed
  ON jobs (status, closed_at DESC);

CREATE INDEX IF NOT EXISTS idx_jobs_root_project_milestone_agg
  ON jobs (reply_to, project, milestone, status, eta, closed_at, updated_at);

CREATE INDEX IF NOT EXISTS idx_audit_events_actor_at
  ON audit_events (actor, at DESC);
