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

-- Only curated publications appear in the teacher tabs. A teacher's other
-- projects stay in the regular feed.
CREATE TABLE IF NOT EXISTS gallery_teacher (
  publication_id TEXT PRIMARY KEY REFERENCES gallery(id) ON DELETE CASCADE
);

-- Unlisted links have independent random IDs and never enter a feed query.
CREATE TABLE IF NOT EXISTS shared_links (
  id TEXT PRIMARY KEY,
  owner INTEGER NOT NULL,
  local_id TEXT NOT NULL,
  content TEXT NOT NULL,
  UNIQUE(owner, local_id)
);

-- Gallery ownership and permissions use the immutable numeric GitHub ID.
-- These roles grant no access to the separate classroom database.
CREATE TABLE IF NOT EXISTS gallery_users (
  github_id INTEGER PRIMARY KEY,
  login TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'admin'))
);
CREATE TABLE IF NOT EXISTS gallery_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL
);
