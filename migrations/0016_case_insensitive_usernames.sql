-- Account names must remain unique regardless of capitalization for login and sharing.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase
  ON users(username COLLATE NOCASE);
