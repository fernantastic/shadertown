-- Credentials for browser sessions. Shadertown account identity and content
-- belong to the user's AT Protocol account and their Spaces.
CREATE TABLE atproto_studio_sessions (
  token_hash TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  did TEXT NOT NULL,
  handle TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  lock_id TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX atproto_studio_sessions_expiry ON atproto_studio_sessions(expires_at);
