-- The current version of an item is the digest of its newest new-item or new-version event
-- (CURRENT_DIGEST_SQL in src/postgres.ts). The index from 003 covers new-version only, so that
-- query could not use it and walked the whole events table once per listed item.
CREATE INDEX IF NOT EXISTS events_item_current_idx ON events (item_id, seq DESC)
  WHERE type IN ('new-item', 'new-version') AND digest IS NOT NULL;
