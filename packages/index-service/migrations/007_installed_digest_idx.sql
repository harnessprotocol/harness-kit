-- Finds the other items with the same installed files (duplicate listings).
CREATE INDEX IF NOT EXISTS versions_installed_digest_idx ON versions (installed_digest);
