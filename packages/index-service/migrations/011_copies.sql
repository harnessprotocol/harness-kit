-- One listing per set of identical installed files (same kind). copy_of names the listed item and
-- is null on that item; copies is the size of its set. The crawl job recomputes both when it
-- finishes (MARK_COPIES_SQL in src/postgres.ts, which a test checks this file holds exactly).
ALTER TABLE items ADD COLUMN IF NOT EXISTS copy_of text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS copies integer NOT NULL DEFAULT 1;
-- Finds the other items with the same installed files, for the detail page.
CREATE INDEX IF NOT EXISTS versions_installed_digest_idx ON versions (installed_digest);

WITH evented AS (
  SELECT DISTINCT ON (item_id) item_id, digest FROM events
  WHERE type IN ('new-item', 'new-version') AND digest IS NOT NULL ORDER BY item_id, seq DESC),
latest AS (SELECT DISTINCT ON (item_id) item_id, installed_digest FROM versions ORDER BY item_id, n DESC),
installed AS (
  SELECT latest.item_id, coalesce(v.installed_digest, latest.installed_digest) AS digest
  FROM latest
  LEFT JOIN evented e ON e.item_id = latest.item_id
  LEFT JOIN versions v ON v.item_id = e.item_id AND v.digest = e.digest),
grouped AS (
  SELECT items.id, first_value(items.id) OVER listing AS shown, count(*) OVER copies AS n
  FROM items LEFT JOIN installed ON installed.item_id = items.id
  WHERE items.status = 'active'
  WINDOW copies AS (PARTITION BY items.kind, coalesce(installed.digest, items.id)),
    listing AS (copies ORDER BY coalesce(items.stars, -1) DESC, items.first_seen, items.id COLLATE "C")),
marked AS (
  SELECT id, nullif(shown, id) AS copy_of, CASE WHEN shown = id THEN n::integer ELSE 1 END AS copies FROM grouped)
UPDATE items SET copy_of = marked.copy_of, copies = marked.copies FROM marked
WHERE items.id = marked.id AND (items.copy_of, items.copies) IS DISTINCT FROM (marked.copy_of, marked.copies);
