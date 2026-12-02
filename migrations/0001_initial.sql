PRAGMA foreign_keys = ON;

CREATE TABLE sections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
  section_id TEXT REFERENCES sections(id),
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sketches (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  section_id TEXT REFERENCES sections(id),
  title TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'class', 'professor')),
  current_revision_id TEXT,
  thumbnail BLOB,
  thumbnail_type TEXT,
  source_sketch_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sketch_revisions (
  id TEXT PRIMARY KEY,
  sketch_id TEXT NOT NULL REFERENCES sketches(id) ON DELETE CASCADE,
  shader_frag TEXT NOT NULL,
  tweaks_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'autosave', 'manual')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE INDEX sketches_owner_idx ON sketches(owner_id, updated_at DESC);
CREATE INDEX sketches_visibility_idx ON sketches(visibility, section_id, updated_at DESC);
CREATE INDEX revisions_sketch_idx ON sketch_revisions(sketch_id, created_at DESC);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);

INSERT INTO sections (id, name, created_at) VALUES
  ('section-1', 'Section 1', '2026-09-14T00:00:00.000Z'),
  ('section-2', 'Section 2', '2026-09-14T00:00:00.000Z');
