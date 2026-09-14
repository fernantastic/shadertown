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

INSERT INTO users (id, username, display_name, password_salt, password_hash, role, section_id, created_at) VALUES
  ('user-professor', 'professor', 'Professor', 'f22d4552d13932c6ff57d783c377e75b', '323600d7e02dffac439ee066e6524523dc449882872fc63be6f94abde5dcf49f', 'admin', NULL, '2026-09-14T00:00:00.000Z'),
  ('user-luna', 'luna', 'Luna', '7b6dedc2e1ae03b08b2873e8307a484e', 'fcbf764506643da33dc05e0781aa83664beb37a48c699edd0c5b589f817820c6', 'student', 'section-1', '2026-09-14T00:00:00.000Z'),
  ('user-marlowe', 'marlowe', 'Marlowe', 'a7672fc72c129c1cedc98b234a7caeb0', '1790db132cc4e516009d3d62257ba4c40afd88d4cc088a950459b4594d31d724', 'student', 'section-1', '2026-09-14T00:00:00.000Z'),
  ('user-nico', 'nico', 'Nico', '5455caca486b6db7e25788c3d8bb0d3a', 'b3c9eac4faa051ad5395c3ae71fb55594105131d8f7bd71dc0ccd10c76636dba', 'student', 'section-1', '2026-09-14T00:00:00.000Z'),
  ('user-priya', 'priya', 'Priya', 'a3bdd48d6513893c714480db3457199b', '4aeeee73c8c84f38da835df2885b2891c00869249f580fd2a39b94c3b22c1ca9', 'student', 'section-2', '2026-09-14T00:00:00.000Z'),
  ('user-zora', 'zora', 'Zora', '20973b8a42928b5b84deb3d747408f28', '8d679469c58b7edde87c9d9331fbd9f4b5a07a7a31f148b1177c8312c338efd1', 'student', 'section-2', '2026-09-14T00:00:00.000Z');
