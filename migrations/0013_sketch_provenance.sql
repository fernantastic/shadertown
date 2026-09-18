CREATE TABLE sketch_provenance (
  sketch_id TEXT NOT NULL REFERENCES sketches(id) ON DELETE CASCADE,
  ancestor_id TEXT NOT NULL,
  depth INTEGER NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('online', 'bundled')),
  title TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  source_created_at TEXT,
  forked_at TEXT NOT NULL,
  PRIMARY KEY (sketch_id, depth)
);

CREATE INDEX sketch_provenance_ancestor_idx ON sketch_provenance(ancestor_id);

INSERT INTO sketch_provenance
  (sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at)
WITH RECURSIVE lineage(sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at, path) AS (
  SELECT child.id,
         child.source_sketch_id,
         0,
         CASE WHEN parent.id IS NULL THEN 'bundled' ELSE 'online' END,
         COALESCE(parent.title, child.source_sketch_id),
         COALESCE(owner.display_name, 'Unknown'),
         parent.created_at,
         child.created_at,
         '|' || child.id || '|' || child.source_sketch_id || '|'
  FROM sketches child
  LEFT JOIN sketches parent ON parent.id = child.source_sketch_id
  LEFT JOIN users owner ON owner.id = parent.owner_id
  WHERE child.source_sketch_id IS NOT NULL

  UNION ALL

  SELECT lineage.sketch_id,
         parent.source_sketch_id,
         lineage.depth + 1,
         CASE WHEN ancestor.id IS NULL THEN 'bundled' ELSE 'online' END,
         COALESCE(ancestor.title, parent.source_sketch_id),
         COALESCE(owner.display_name, 'Unknown'),
         ancestor.created_at,
         parent.created_at,
         lineage.path || parent.source_sketch_id || '|'
  FROM lineage
  JOIN sketches parent ON parent.id = lineage.ancestor_id
  LEFT JOIN sketches ancestor ON ancestor.id = parent.source_sketch_id
  LEFT JOIN users owner ON owner.id = ancestor.owner_id
  WHERE parent.source_sketch_id IS NOT NULL
    AND instr(lineage.path, '|' || parent.source_sketch_id || '|') = 0
)
SELECT sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at
FROM lineage;
