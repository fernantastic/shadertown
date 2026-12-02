CREATE TABLE media_transfers (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX media_transfers_actor ON media_transfers(actor);
CREATE INDEX media_transfers_expiry ON media_transfers(expires_at);
