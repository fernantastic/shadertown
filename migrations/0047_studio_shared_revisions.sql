CREATE TABLE studio_shared_revisions (
  sketch_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  author_did TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  base_revision_id TEXT NOT NULL,
  PRIMARY KEY (sketch_id, revision_id)
);

CREATE INDEX studio_shared_revisions_latest
  ON studio_shared_revisions (sketch_id, saved_at DESC, revision_id DESC);
