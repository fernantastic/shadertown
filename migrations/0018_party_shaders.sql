ALTER TABLE sketches ADD COLUMN purpose TEXT CHECK (purpose IS NULL OR purpose = 'party');

CREATE UNIQUE INDEX sketches_party_owner_idx
  ON sketches(owner_id)
  WHERE purpose = 'party';

INSERT INTO sketches
  (id, owner_id, section_id, class, title, visibility, editable_by, is_draft, current_revision_id, saved_revision_id, saved_at, source_sketch_id, created_at, updated_at, note, category, purpose)
SELECT
  'party-' || id,
  id,
  section_id,
  class,
  'My party shader',
  'private',
  'everyone',
  0,
  'party-revision-' || id,
  'party-revision-' || id,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  'This is your own shader, but you can share the link to other students to come edit it with you in realtime',
  '',
  'party'
FROM users
WHERE role = 'student';

INSERT INTO sketch_revisions
  (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, trigger, created_by, created_at)
SELECT
  'party-revision-' || id,
  'party-' || id,
  'void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

    vec3 col = vec3(0.);

    col.r = uv.x;
    col.g = uv.y;

    fragColor = vec4(col, 1.0);
}
',
  '{}',
  '34d0b1d886c9dae82afc8ad42f2c71b20dd7fae54fa530640804363348d20c44',
  'create',
  'create',
  NULL,
  NULL,
  id,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users
WHERE role = 'student';

INSERT INTO multiuser_rooms
  (id, sketch_id, created_by, archived_at, created_at, updated_at)
SELECT
  'party-' || id,
  'party-' || id,
  id,
  NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users
WHERE role = 'student';
