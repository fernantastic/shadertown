ALTER TABLE sketch_revisions ADD COLUMN thumbnail BLOB;
ALTER TABLE sketch_revisions ADD COLUMN thumbnail_type TEXT;

UPDATE sketch_revisions
SET thumbnail = (SELECT thumbnail FROM sketches WHERE sketches.id = sketch_revisions.sketch_id),
    thumbnail_type = (SELECT thumbnail_type FROM sketches WHERE sketches.id = sketch_revisions.sketch_id)
WHERE id = (SELECT current_revision_id FROM sketches WHERE sketches.id = sketch_revisions.sketch_id);
