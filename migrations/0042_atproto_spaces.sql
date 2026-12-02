ALTER TABLE sessions ADD COLUMN membership_space TEXT;

CREATE TABLE atproto_workspace_session (
  origin TEXT NOT NULL,
  did TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (origin, did)
);

CREATE TABLE atproto_workspace_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  space TEXT NOT NULL,
  origin TEXT NOT NULL,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  retry_after INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE atproto_workspace_outbox (
  table_name TEXT NOT NULL,
  row_key TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  queued_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (table_name, row_key)
);

CREATE INDEX atproto_workspace_outbox_queue ON atproto_workspace_outbox (queued_at);

-- Journal changed keys inside the same transaction, including realtime and cascading writes.

CREATE TRIGGER atproto_workspace_sections_insert AFTER INSERT ON sections
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sections', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sections_update AFTER UPDATE ON sections
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sections', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'sections', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sections_delete AFTER DELETE ON sections
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sections', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_users_insert AFTER INSERT ON users
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('users', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_users_update AFTER UPDATE ON users
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('users', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'users', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_users_delete AFTER DELETE ON users
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('users', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_class_values_insert AFTER INSERT ON class_values
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('class_values', json_array(NEW.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_class_values_update AFTER UPDATE ON class_values
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('class_values', json_array(NEW.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'class_values', json_array(OLD.name) WHERE json_array(OLD.name) != json_array(NEW.name)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_class_values_delete AFTER DELETE ON class_values
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('class_values', json_array(OLD.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_category_order_insert AFTER INSERT ON category_order
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('category_order', json_array(NEW.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_category_order_update AFTER UPDATE ON category_order
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('category_order', json_array(NEW.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'category_order', json_array(OLD.name) WHERE json_array(OLD.name) != json_array(NEW.name)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_category_order_delete AFTER DELETE ON category_order
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('category_order', json_array(OLD.name))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketches_insert AFTER INSERT ON sketches
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketches', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketches_update AFTER UPDATE ON sketches
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketches', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'sketches', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketches_delete AFTER DELETE ON sketches
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketches', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_revisions_insert AFTER INSERT ON sketch_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_revisions', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_revisions_update AFTER UPDATE ON sketch_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_revisions', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'sketch_revisions', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_revisions_delete AFTER DELETE ON sketch_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_revisions', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_aliases_insert AFTER INSERT ON sketch_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_aliases', json_array(NEW.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_aliases_update AFTER UPDATE ON sketch_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_aliases', json_array(NEW.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'sketch_aliases', json_array(OLD.alias) WHERE json_array(OLD.alias) != json_array(NEW.alias)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_aliases_delete AFTER DELETE ON sketch_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_aliases', json_array(OLD.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_provenance_insert AFTER INSERT ON sketch_provenance
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_provenance', json_array(NEW.sketch_id, NEW.depth))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_provenance_update AFTER UPDATE ON sketch_provenance
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_provenance', json_array(NEW.sketch_id, NEW.depth))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'sketch_provenance', json_array(OLD.sketch_id, OLD.depth) WHERE json_array(OLD.sketch_id, OLD.depth) != json_array(NEW.sketch_id, NEW.depth)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_sketch_provenance_delete AFTER DELETE ON sketch_provenance
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('sketch_provenance', json_array(OLD.sketch_id, OLD.depth))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_multiuser_rooms_insert AFTER INSERT ON multiuser_rooms
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('multiuser_rooms', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_multiuser_rooms_update AFTER UPDATE ON multiuser_rooms
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('multiuser_rooms', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'multiuser_rooms', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_multiuser_rooms_delete AFTER DELETE ON multiuser_rooms
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('multiuser_rooms', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demos_insert AFTER INSERT ON demos
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demos', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demos_update AFTER UPDATE ON demos
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demos', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'demos', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demos_delete AFTER DELETE ON demos
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demos', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_revisions_insert AFTER INSERT ON demo_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_revisions', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_revisions_update AFTER UPDATE ON demo_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_revisions', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'demo_revisions', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_revisions_delete AFTER DELETE ON demo_revisions
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_revisions', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_aliases_insert AFTER INSERT ON demo_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_aliases', json_array(NEW.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_aliases_update AFTER UPDATE ON demo_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_aliases', json_array(NEW.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'demo_aliases', json_array(OLD.alias) WHERE json_array(OLD.alias) != json_array(NEW.alias)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_demo_aliases_delete AFTER DELETE ON demo_aliases
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('demo_aliases', json_array(OLD.alias))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_config_insert AFTER INSERT ON showcase_config
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_config', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_config_update AFTER UPDATE ON showcase_config
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_config', json_array(NEW.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'showcase_config', json_array(OLD.id) WHERE json_array(OLD.id) != json_array(NEW.id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_config_delete AFTER DELETE ON showcase_config
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_config', json_array(OLD.id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_video_exports_insert AFTER INSERT ON showcase_video_exports
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_video_exports', json_array(NEW.demo_id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_video_exports_update AFTER UPDATE ON showcase_video_exports
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_video_exports', json_array(NEW.demo_id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  SELECT 'showcase_video_exports', json_array(OLD.demo_id) WHERE json_array(OLD.demo_id) != json_array(NEW.demo_id)
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;

CREATE TRIGGER atproto_workspace_showcase_video_exports_delete AFTER DELETE ON showcase_video_exports
WHEN EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
BEGIN
  INSERT INTO atproto_workspace_outbox (table_name, row_key)
  VALUES ('showcase_video_exports', json_array(OLD.demo_id))
  ON CONFLICT (table_name, row_key) DO UPDATE SET version = excluded.version, queued_at = excluded.queued_at;
END;
