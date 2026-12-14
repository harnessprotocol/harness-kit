-- Scans now record what a plugin contains (report.facts.contents). Queue the current version of
-- every listed plugin that lacks it. Apply only once the scanner that records it is deployed: an
-- older scanner would use up the jobs.
INSERT INTO scan_queue (item_id, digest, archive_key)
  SELECT s.item_id, s.digest, 'archives/' || s.digest || '.tgz'
  FROM items i
  CROSS JOIN LATERAL (SELECT coalesce(
    (SELECT digest FROM events WHERE item_id = i.id AND type IN ('new-item', 'new-version') AND digest IS NOT NULL ORDER BY seq DESC LIMIT 1),
    (SELECT digest FROM versions WHERE item_id = i.id ORDER BY n DESC LIMIT 1)) AS digest) cur
  JOIN scans s ON s.item_id = i.id AND s.digest = cur.digest
  WHERE i.kind = 'plugin' AND i.status <> 'delisted' AND s.report->'facts'->'contents' IS NULL
  ON CONFLICT (item_id, digest) DO NOTHING;
