ALTER TABLE showcase_video_exports ADD COLUMN master_key TEXT;
ALTER TABLE showcase_video_exports ADD COLUMN master_revision TEXT;
ALTER TABLE showcase_video_exports ADD COLUMN master_token TEXT;
ALTER TABLE showcase_video_exports ADD COLUMN master_expires INTEGER;
ALTER TABLE showcase_video_exports ADD COLUMN stream_pending TEXT;
ALTER TABLE showcase_video_exports ADD COLUMN stream_uid TEXT;
