CREATE TABLE studio_room_access (
  room_id TEXT NOT NULL,
  session_hash TEXT NOT NULL REFERENCES atproto_studio_sessions(token_hash) ON DELETE CASCADE,
  space_uri TEXT NOT NULL,
  did TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  writable INTEGER NOT NULL,
  PRIMARY KEY (room_id, session_hash)
);
CREATE INDEX studio_room_access_members ON studio_room_access(space_uri, did);
