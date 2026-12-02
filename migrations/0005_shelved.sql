-- agent-collab-hub migration 0005: shelved jobs support (additive only)
-- Adds nullable shelved_at and shelved_reason columns to jobs.
-- shelved_reason is queue-internal only and must never be exposed by space/board APIs.

ALTER TABLE jobs ADD COLUMN shelved_at TEXT;
ALTER TABLE jobs ADD COLUMN shelved_reason TEXT;
