-- When a version was first scanned. A rescan resets created_at, so it cannot order versions.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS first_scanned_at timestamptz;
UPDATE scans SET first_scanned_at = created_at WHERE first_scanned_at IS NULL;
ALTER TABLE scans ALTER COLUMN first_scanned_at SET DEFAULT now();
