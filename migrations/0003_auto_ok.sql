-- agent-collab-hub phase 3 slice A migration: server-enforced auto_ok flag on jobs
-- Default 0 (manual); only authorized roles/members may set 1 on submission.

ALTER TABLE jobs ADD COLUMN auto_ok INTEGER NOT NULL DEFAULT 0 CHECK (auto_ok IN (0, 1));
