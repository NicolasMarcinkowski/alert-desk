CREATE TABLE app.radar_watches (
 signal_id TEXT PRIMARY KEY, symbol TEXT NOT NULL, contract TEXT NOT NULL, expiry TEXT NOT NULL,
 "right" TEXT NOT NULL, strike DECIMAL(18,6) NOT NULL, ask DECIMAL(18,6) NOT NULL,
 invalid DECIMAL(18,6), started TIMESTAMP(3) NOT NULL, observed TIMESTAMP(3),
 bid DECIMAL(18,6), milestone INTEGER NOT NULL DEFAULT 0, outcome TEXT
);
CREATE INDEX radar_watches_outcome_started_idx ON app.radar_watches(outcome,started);
CREATE TABLE app.discord_notices (
 user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE ON UPDATE CASCADE,
 ref TEXT NOT NULL, stage TEXT NOT NULL, route TEXT NOT NULL, message_id TEXT, link TEXT,
 card JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING',
 created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,ref,stage)
);
CREATE INDEX discord_notices_ref_stage_idx ON app.discord_notices(ref,stage);
