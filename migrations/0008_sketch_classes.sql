CREATE TABLE class_values (
  name TEXT PRIMARY KEY,
  position INTEGER NOT NULL
);

INSERT INTO class_values (name, position)
SELECT class, ROW_NUMBER() OVER (ORDER BY class) - 1
FROM (SELECT DISTINCT class FROM users WHERE TRIM(class) <> '');

ALTER TABLE sketches ADD COLUMN class TEXT NOT NULL DEFAULT '';

UPDATE sketches
SET class = COALESCE((SELECT class FROM users WHERE users.id = sketches.owner_id), '');
