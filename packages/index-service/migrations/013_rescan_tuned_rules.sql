-- Rescore every stored scan with the tuned rules: a secret sent as an API credential or used
-- as a webhook URL, an https installer piped to a shell, eval, and findings in test files are
-- no longer critical; decoded payloads and scripts from risky hosts now are. Same queueing as
-- 006: the scanner may replace a stored scan only while its version is queued.
INSERT INTO scan_queue (item_id, digest, archive_key)
  SELECT s.item_id, s.digest, 'archives/' || s.digest || '.tgz'
  FROM scans s JOIN items i ON i.id = s.item_id
  WHERE i.status <> 'delisted'
  ON CONFLICT (item_id, digest) DO NOTHING;
