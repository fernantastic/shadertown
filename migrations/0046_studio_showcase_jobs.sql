CREATE TABLE studio_showcase_jobs (
  item_token TEXT PRIMARY KEY,
  publication_token TEXT NOT NULL REFERENCES studio_publications(token) ON DELETE CASCADE,
  demo_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  aspect TEXT,
  quality REAL,
  priority INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  lease TEXT UNIQUE,
  expires INTEGER,
  error TEXT,
  object_key TEXT
);
CREATE INDEX studio_showcase_jobs_ready ON studio_showcase_jobs(object_key, error, expires);
CREATE TABLE studio_showcase_runner_state (id INTEGER PRIMARY KEY CHECK(id=1), last_seen INTEGER NOT NULL);
