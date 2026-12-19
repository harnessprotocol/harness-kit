-- When a version was first scanned. A rescan resets created_at, so it cannot order versions.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS first_scanned_at timestamptz;
-- Backfilled by a column rewrite: scans_replace_only_queued (006) refuses an UPDATE of a stored scan.
ALTER TABLE scans ALTER COLUMN first_scanned_at TYPE timestamptz USING COALESCE(first_scanned_at, created_at);
ALTER TABLE scans ALTER COLUMN first_scanned_at SET DEFAULT now();
