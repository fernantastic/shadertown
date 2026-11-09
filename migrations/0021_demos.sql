CREATE TABLE demos (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  section_id TEXT REFERENCES sections(id),
  class TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'class', 'professor')),
  editable_by TEXT NOT NULL DEFAULT 'only_me' CHECK (editable_by IN ('only_me', 'everyone')),
  default_duration REAL NOT NULL DEFAULT 10 CHECK (default_duration > 0),
  items_json TEXT NOT NULL DEFAULT '[]',
  thumbnail BLOB,
  thumbnail_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX demos_owner_idx ON demos(owner_id, updated_at DESC);
CREATE INDEX demos_section_idx ON demos(section_id, updated_at DESC);
