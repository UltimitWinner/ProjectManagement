CREATE TABLE IF NOT EXISTS user_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  goal_type TEXT NOT NULL CHECK(goal_type IN ('number', 'boolean')),
  unit TEXT NOT NULL DEFAULT '',
  target_value REAL DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_goal_entries (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  numeric_value REAL DEFAULT NULL,
  boolean_value INTEGER DEFAULT NULL,
  recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(goal_id) REFERENCES user_goals(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_goals_user_updated ON user_goals(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_goal_entries_goal_time ON user_goal_entries(goal_id, recorded_at DESC);
