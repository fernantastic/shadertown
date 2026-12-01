CREATE TABLE showcase_video_exports (
  demo_id TEXT PRIMARY KEY REFERENCES demos(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  expires INTEGER,
  leased_revision TEXT,
  error TEXT,
  checked INTEGER NOT NULL DEFAULT 0,
  published_revision TEXT,
  object_key TEXT
);

CREATE VIEW showcase_export_candidates AS
SELECT d.id, r.id AS revision FROM demos d
JOIN demo_revisions r ON r.demo_id = d.id AND r.edit_version = d.edit_version
WHERE d.deleted_at IS NULL AND (
  d.visibility = 'professor' OR (d.visibility = 'class' AND d.editable_by != 'everyone') OR EXISTS (
    SELECT 1 FROM showcase_config c, json_each(c.queue_json) e
    WHERE c.id = 1 AND json_extract(e.value, '$.kind') = 'demo'
      AND json_extract(e.value, '$.id') = d.id
  )
);
