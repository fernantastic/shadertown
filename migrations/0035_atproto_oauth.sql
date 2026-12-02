ALTER TABLE users ADD COLUMN atproto_did TEXT;
ALTER TABLE users ADD COLUMN atproto_handle TEXT;
CREATE UNIQUE INDEX users_atproto_did_idx ON users(atproto_did);

ALTER TABLE users DROP COLUMN password_salt;
ALTER TABLE users DROP COLUMN password_hash;
DELETE FROM sessions;

CREATE TABLE atproto_oauth_states (
  state TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  browser_token TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX atproto_oauth_states_expiry_idx ON atproto_oauth_states(expires_at);
