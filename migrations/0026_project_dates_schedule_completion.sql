ALTER TABLE projects ADD COLUMN start_date TEXT DEFAULT NULL;
ALTER TABLE projects ADD COLUMN end_date TEXT DEFAULT NULL;

ALTER TABLE project_schedule_assignments ADD COLUMN folder_id TEXT DEFAULT NULL REFERENCES folders(id) ON DELETE SET NULL;
ALTER TABLE project_schedule_assignments ADD COLUMN series_id TEXT DEFAULT NULL;
ALTER TABLE project_schedule_assignments ADD COLUMN repeat_frequency TEXT NOT NULL DEFAULT '';
ALTER TABLE project_schedule_assignments ADD COLUMN repeat_interval INTEGER NOT NULL DEFAULT 1;
ALTER TABLE project_schedule_assignments ADD COLUMN repeat_until TEXT DEFAULT NULL;
ALTER TABLE project_schedule_assignments ADD COLUMN completed_at DATETIME DEFAULT NULL;
ALTER TABLE project_schedule_assignments ADD COLUMN time_entry_id TEXT DEFAULT NULL;

ALTER TABLE time_entries ADD COLUMN schedule_assignment_id TEXT DEFAULT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_schedule_assignment
  ON time_entries(schedule_assignment_id) WHERE schedule_assignment_id IS NOT NULL;
