-- Apply only to the standalone preview GALLERY binding, not the account DB.
CREATE TABLE IF NOT EXISTS gallery (
  id TEXT PRIMARY KEY,
  owner INTEGER NOT NULL,
  local_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('sketch', 'demo')),
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  published_at TEXT NOT NULL,
  UNIQUE(owner, local_id)
);
CREATE INDEX IF NOT EXISTS gallery_browse ON gallery(kind, published_at DESC);
