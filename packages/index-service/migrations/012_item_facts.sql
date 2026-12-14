-- Scans now record context cost and access (src/facts.ts). Queue every version scanned before
-- that, so the scanner fills them in. The crawler stores each version's archive under its digest.
INSERT INTO scan_queue (item_id, digest, archive_key)
  SELECT s.item_id, s.digest, 'archives/' || s.digest || '.tgz'
  FROM scans s JOIN items i ON i.id = s.item_id
  WHERE i.status <> 'delisted' AND s.report->'facts' IS NULL
  ON CONFLICT (item_id, digest) DO NOTHING;
