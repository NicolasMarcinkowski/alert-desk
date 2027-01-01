ALTER TABLE app.discord_notices
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN retry_at TIMESTAMP(3),
  ADD COLUMN edit_pending BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX discord_notices_status_retry_at_idx ON app.discord_notices(status,retry_at);
ALTER TABLE app.idea_tracking ADD COLUMN option_ended_at TIMESTAMP(3);
ALTER TABLE app.radar_watches ADD COLUMN stop_at TIMESTAMP(3);
