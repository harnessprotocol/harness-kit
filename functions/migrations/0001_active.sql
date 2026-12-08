CREATE TABLE IF NOT EXISTS active (
  day TEXT NOT NULL,
  id TEXT NOT NULL,
  app TEXT NOT NULL,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  PRIMARY KEY (day, id, app)
);

CREATE INDEX IF NOT EXISTS idx_active_day ON active (day);
