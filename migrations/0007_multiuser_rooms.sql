CREATE TABLE multiuser_rooms (
  id TEXT PRIMARY KEY,
  sketch_id TEXT NOT NULL UNIQUE REFERENCES sketches(id) ON DELETE CASCADE,
  room_type TEXT NOT NULL CHECK (room_type IN ('section', 'invite')),
  section_id TEXT REFERENCES sections(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  invite_token_hash TEXT,
  invite_enabled INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((room_type = 'section' AND section_id IS NOT NULL) OR (room_type = 'invite' AND section_id IS NULL))
);

CREATE TABLE multiuser_room_members (
  room_id TEXT NOT NULL REFERENCES multiuser_rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE UNIQUE INDEX multiuser_section_room_idx
  ON multiuser_rooms(section_id)
  WHERE room_type = 'section' AND archived_at IS NULL;

CREATE INDEX multiuser_rooms_creator_idx ON multiuser_rooms(created_by, archived_at, updated_at DESC);
CREATE INDEX multiuser_room_members_user_idx ON multiuser_room_members(user_id, room_id);
