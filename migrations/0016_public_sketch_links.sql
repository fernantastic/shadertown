ALTER TABLE sketches ADD COLUMN public_slug TEXT;

CREATE UNIQUE INDEX sketches_public_slug_idx
  ON sketches(public_slug)
  WHERE public_slug IS NOT NULL;
