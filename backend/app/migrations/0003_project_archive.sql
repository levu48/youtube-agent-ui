-- Archive (UI only): an archived project is hidden from the dashboard's active list and is
-- read-only in the studio until it is unarchived. Nothing in the engine project changes.
ALTER TABLE projects ADD COLUMN archived_at TEXT;
