ALTER TABLE user_email_preferences
  ADD COLUMN alert_due_soon_minutes INTEGER NOT NULL DEFAULT 60;
