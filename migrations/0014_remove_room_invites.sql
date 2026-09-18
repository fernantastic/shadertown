UPDATE sketches
SET visibility = 'class',
    section_id = (
      SELECT section_id
      FROM multiuser_rooms
      WHERE multiuser_rooms.sketch_id = sketches.id
    )
WHERE visibility = 'private'
  AND id IN (
    SELECT sketch_id
    FROM multiuser_rooms
    WHERE room_type = 'section' AND section_id IS NOT NULL
  );

CREATE TABLE multiuser_rooms_next (
  id TEXT PRIMARY KEY,
  sketch_id TEXT NOT NULL UNIQUE REFERENCES sketches(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO multiuser_rooms_next
  (id, sketch_id, created_by, archived_at, created_at, updated_at)
SELECT id, sketch_id, created_by, archived_at, created_at, updated_at
FROM multiuser_rooms;

DROP TABLE multiuser_room_members;
DROP TABLE multiuser_rooms;
ALTER TABLE multiuser_rooms_next RENAME TO multiuser_rooms;

CREATE INDEX multiuser_rooms_creator_idx
  ON multiuser_rooms(created_by, archived_at, updated_at DESC);
