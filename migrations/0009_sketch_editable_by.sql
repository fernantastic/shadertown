ALTER TABLE sketches ADD COLUMN editable_by TEXT NOT NULL DEFAULT 'only_me' CHECK (editable_by IN ('only_me', 'everyone'));

UPDATE sketches
SET editable_by = 'everyone'
WHERE id IN (SELECT sketch_id FROM multiuser_rooms WHERE archived_at IS NULL);
