ALTER TABLE users ADD COLUMN showcase_public_slug TEXT;

CREATE UNIQUE INDEX users_showcase_public_slug_idx
  ON users(showcase_public_slug)
  WHERE showcase_public_slug IS NOT NULL;
