ALTER TABLE demos ADD COLUMN short_id TEXT;

CREATE UNIQUE INDEX demos_short_id_idx ON demos(short_id);

CREATE TABLE demo_aliases (
  alias TEXT PRIMARY KEY,
  demo_id TEXT NOT NULL UNIQUE
);

CREATE TRIGGER assign_demo_short_id
AFTER UPDATE OF short_id ON demos
WHEN NEW.short_id IS NULL
BEGIN
  INSERT INTO demo_aliases (alias, demo_id)
  SELECT candidate, NEW.id FROM (
    WITH RECURSIVE attempts(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM attempts WHERE n < 100
    ), candidates AS MATERIALIZED (
      SELECT substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) || substr('abcdefghijklmnopqrstuvwxyz0123456789', abs(random() % 36) + 1, 1) AS candidate FROM attempts
    )
    SELECT candidate FROM candidates
    WHERE NOT EXISTS (SELECT 1 FROM demo_aliases WHERE alias = candidate)
    LIMIT 1
  );
  SELECT RAISE(ABORT, 'Could not allocate demo alias') WHERE changes() = 0;
  UPDATE demos SET short_id = (SELECT alias FROM demo_aliases WHERE demo_id = NEW.id) WHERE id = NEW.id;
END;

CREATE TRIGGER create_demo_short_id
AFTER INSERT ON demos
BEGIN
  UPDATE demos SET short_id = NULL WHERE id = NEW.id;
END;

UPDATE demos SET short_id = NULL;

