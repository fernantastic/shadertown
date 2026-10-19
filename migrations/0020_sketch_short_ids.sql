ALTER TABLE sketches ADD COLUMN short_id TEXT;

CREATE UNIQUE INDEX sketches_short_id_idx ON sketches(short_id);

CREATE TABLE sketch_aliases (
  alias TEXT PRIMARY KEY,
  sketch_id TEXT NOT NULL UNIQUE
);

CREATE TRIGGER assign_sketch_short_id
AFTER UPDATE OF short_id ON sketches
WHEN NEW.short_id IS NULL
BEGIN
  INSERT INTO sketch_aliases (alias, sketch_id)
  SELECT candidate, NEW.id FROM (
    WITH RECURSIVE attempts(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM attempts WHERE n < 100
    ), candidates AS MATERIALIZED (
      SELECT substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) AS candidate FROM attempts
    )
    SELECT candidate FROM candidates
    WHERE NOT EXISTS (SELECT 1 FROM sketch_aliases WHERE alias = candidate)
    LIMIT 1
  );
  SELECT RAISE(ABORT, 'Could not allocate sketch alias') WHERE changes() = 0;
  UPDATE sketches SET short_id = (SELECT alias FROM sketch_aliases WHERE sketch_id = NEW.id) WHERE id = NEW.id;
END;

CREATE TRIGGER create_sketch_short_id
AFTER INSERT ON sketches
BEGIN
  UPDATE sketches SET short_id = NULL WHERE id = NEW.id;
END;

UPDATE sketches SET short_id = NULL;
