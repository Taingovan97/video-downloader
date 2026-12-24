-- Keys of downloads removed from the history. A repeated request with such a key must not start the download again.
CREATE TABLE removed (idempotency_key TEXT PRIMARY KEY, removed_at INTEGER NOT NULL);
