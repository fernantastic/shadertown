ALTER TABLE sketches ADD COLUMN saved_revision_id TEXT;
ALTER TABLE sketches ADD COLUMN saved_at TEXT;
ALTER TABLE sketch_revisions ADD COLUMN action TEXT;
ALTER TABLE sketch_revisions ADD COLUMN source_revision_id TEXT;
ALTER TABLE sketch_revisions ADD COLUMN trigger TEXT;

UPDATE sketch_revisions SET action = CASE kind
  WHEN 'create' THEN 'create'
  WHEN 'manual' THEN 'save'
  ELSE 'autosave'
END WHERE action IS NULL;

UPDATE sketches
SET saved_revision_id = COALESCE(
      (SELECT r.id FROM sketch_revisions r
       WHERE r.sketch_id = sketches.id AND r.kind IN ('create', 'manual')
       ORDER BY r.created_at DESC LIMIT 1),
      current_revision_id
    ),
    saved_at = COALESCE(
      (SELECT r.created_at FROM sketch_revisions r
       WHERE r.sketch_id = sketches.id AND r.kind IN ('create', 'manual')
       ORDER BY r.created_at DESC LIMIT 1),
      updated_at
    )
WHERE saved_revision_id IS NULL;

CREATE INDEX sketches_saved_idx ON sketches(saved_at DESC);
CREATE INDEX revisions_saved_source_idx ON sketch_revisions(source_revision_id);
