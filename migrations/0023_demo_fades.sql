ALTER TABLE demos ADD COLUMN fade_in_duration REAL NOT NULL DEFAULT 0 CHECK (fade_in_duration >= 0);
ALTER TABLE demos ADD COLUMN fade_out_duration REAL NOT NULL DEFAULT 0 CHECK (fade_out_duration >= 0);
