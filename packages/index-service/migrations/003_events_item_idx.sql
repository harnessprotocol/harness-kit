-- The read API resolves an item's current version from its newest new-version event.
CREATE INDEX IF NOT EXISTS events_item_new_version_idx ON events (item_id, seq DESC) WHERE type = 'new-version';
