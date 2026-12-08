-- The crawl job's role. It writes items, versions, events, crawl state and scan jobs;
-- it never reads scans, signatures or the scan queue, and never touches the blocklist.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'index_crawler') THEN
    CREATE ROLE index_crawler NOLOGIN;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE ON items, crawl_state TO index_crawler;
-- Versions are append-only: addVersion inserts with ON CONFLICT DO NOTHING.
GRANT SELECT, INSERT ON versions TO index_crawler;
GRANT USAGE ON SEQUENCE versions_n_seq TO index_crawler;
-- appendEvent bumps the counter and inserts in one statement, returning the new row.
GRANT SELECT, INSERT ON events TO index_crawler;
GRANT SELECT, UPDATE ON event_counter TO index_crawler;
-- INSERT ... ON CONFLICT DO NOTHING needs SELECT on the conflict target's columns.
GRANT INSERT, SELECT (item_id, digest) ON scan_queue TO index_crawler;
GRANT SELECT ON flags TO index_crawler;
