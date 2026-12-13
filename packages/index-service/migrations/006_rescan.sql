-- Rescans. A scanner rules change leaves stored scans stale, so the scanner may now replace one,
-- but only for a version that is still queued: it cannot insert into scan_queue, and it can no
-- longer repoint a queue row, so which scans are replaceable is decided by whoever enqueues.
GRANT SELECT, UPDATE ON scans TO index_scanner;
REVOKE UPDATE ON scan_queue FROM index_scanner;
GRANT UPDATE (claimed_at, attempts) ON scan_queue TO index_scanner;

CREATE OR REPLACE FUNCTION scans_replace_only_queued() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.item_id <> OLD.item_id OR NEW.digest <> OLD.digest
     OR NOT EXISTS (SELECT 1 FROM scan_queue WHERE item_id = OLD.item_id AND digest = OLD.digest) THEN
    RAISE EXCEPTION 'a stored scan is replaced only for a queued version';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS scans_replace_only_queued ON scans;
CREATE TRIGGER scans_replace_only_queued BEFORE UPDATE ON scans
  FOR EACH ROW EXECUTE FUNCTION scans_replace_only_queued();

-- Jobs the new scan code claimed before this ran could not store a result, so they get their
-- attempts back instead of being abandoned as not_scanned.
UPDATE scan_queue SET claimed_at = NULL, attempts = 0;

-- Queue every stored scan once, to rescore it with the current rules. The crawler stores each
-- version's archive under its folder digest.
INSERT INTO scan_queue (item_id, digest, archive_key)
  SELECT s.item_id, s.digest, 'archives/' || s.digest || '.tgz'
  FROM scans s JOIN items i ON i.id = s.item_id
  WHERE i.status <> 'delisted'
  ON CONFLICT (item_id, digest) DO NOTHING;
