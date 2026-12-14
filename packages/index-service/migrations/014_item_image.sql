-- Copies of listing pictures (src/covers.ts).
--
-- items.cover describes the copy an item shows: its file keys and addresses, the license and
-- the repo it came from. Null when there is none.
ALTER TABLE items ADD COLUMN IF NOT EXISTS cover jsonb;

-- Every file written to the image store. The crawl job deletes those no active item uses.
CREATE TABLE IF NOT EXISTS covers (
  key     text PRIMARY KEY,
  item_id text NOT NULL,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS covers_item_idx ON covers (item_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON covers TO index_crawler;
