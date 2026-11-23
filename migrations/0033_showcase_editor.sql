CREATE TABLE showcase_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 0,
  moments_json TEXT NOT NULL DEFAULT '[]',
  queue_json TEXT NOT NULL DEFAULT '[]'
);

INSERT INTO showcase_config (id) VALUES (1);
