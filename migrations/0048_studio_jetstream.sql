CREATE TABLE studio_stream_spaces (
  origin TEXT NOT NULL, space TEXT NOT NULL, owner TEXT NOT NULL,
  ready_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (origin, space)
);
CREATE TABLE studio_stream_checkpoint (
  origin TEXT PRIMARY KEY, archive TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE studio_stream_sketches (
  origin TEXT NOT NULL, space TEXT NOT NULL, did TEXT NOT NULL, rkey TEXT NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (origin, space, did, rkey),
  FOREIGN KEY (origin, space) REFERENCES studio_stream_spaces ON DELETE CASCADE
);
CREATE TABLE studio_stream_account (
  origin TEXT NOT NULL, did TEXT NOT NULL, active INTEGER NOT NULL,
  PRIMARY KEY (origin, did)
);
CREATE INDEX studio_stream_grants ON atproto_studio_sessions(did, expires_at DESC);
CREATE INDEX studio_stream_author ON studio_stream_sketches(origin, did);

CREATE TABLE studio_stream_proofs (
  id TEXT PRIMARY KEY, grant_hash TEXT NOT NULL, origin TEXT NOT NULL, space TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX studio_stream_proof_grant ON studio_stream_proofs(grant_hash, expires);
CREATE TRIGGER studio_stream_guard_logout BEFORE DELETE ON atproto_studio_sessions
WHEN EXISTS(SELECT 1 FROM studio_stream_proofs WHERE grant_hash=OLD.token_hash AND expires>unixepoch())
BEGIN SELECT RAISE(ABORT, 'studio proof in flight'); END;
CREATE TRIGGER studio_stream_guard_refresh BEFORE UPDATE OF payload ON atproto_studio_sessions
WHEN EXISTS(SELECT 1 FROM studio_stream_proofs WHERE grant_hash=OLD.token_hash AND expires>unixepoch())
BEGIN SELECT RAISE(ABORT, 'studio proof in flight'); END;
CREATE TRIGGER studio_stream_guard_removal BEFORE DELETE ON studio_stream_spaces
WHEN EXISTS(SELECT 1 FROM studio_stream_proofs WHERE origin=OLD.origin AND space=OLD.space AND expires>unixepoch())
BEGIN SELECT RAISE(ABORT, 'studio proof in flight'); END;
