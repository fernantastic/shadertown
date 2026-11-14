ALTER TABLE demos ADD COLUMN public_slug TEXT;
CREATE UNIQUE INDEX demos_public_slug_idx ON demos(public_slug) WHERE public_slug IS NOT NULL;
