ALTER TABLE demos ADD COLUMN render_json TEXT;
ALTER TABLE demos ADD COLUMN source_demo_id TEXT;
ALTER TABLE demos ADD COLUMN source_revision_id TEXT;
CREATE TABLE demo_revisions (
  id TEXT PRIMARY KEY,
  demo_id TEXT NOT NULL REFERENCES demos(id) ON DELETE CASCADE,
  edit_version INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  action TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE(demo_id, edit_version)
);
CREATE INDEX demo_revisions_demo ON demo_revisions(demo_id, created_at DESC);
INSERT INTO demo_revisions (id, demo_id, edit_version, data_json, action, created_by, created_at)
SELECT lower(hex(randomblob(16))), id, edit_version,
  json_object('title',title,'note',note,'category',category,'defaultDuration',default_duration,'fadeInDuration',fade_in_duration,'fadeOutDuration',fade_out_duration,'items',json(items_json),'audio',json(audio_json),'render',json(render_json)),
  'save', owner_id, updated_at FROM demos;
