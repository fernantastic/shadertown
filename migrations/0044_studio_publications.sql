CREATE TABLE studio_publications (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('sketch', 'demo', 'showcase')),
  subject TEXT NOT NULL,
  owner_did TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);
