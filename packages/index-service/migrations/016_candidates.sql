-- Repos the crawler knows of, one row each, replacing the capped `repos:discovered` list and
-- `crawl:position`. `head` is the default-branch commit last seen by the cheap batched check;
-- `done` the commit last processed under crawl rules `rules`. A repo is walked while either
-- differs or its stored etag was cleared (forced re-read).
CREATE TABLE IF NOT EXISTS candidates (
  key text PRIMARY KEY,
  name text NOT NULL,
  source text NOT NULL,
  seq bigserial,
  stars integer,
  head text,
  done text,
  rules integer,
  discovered_at timestamptz NOT NULL,
  checked_at timestamptz,
  walked_at timestamptz,
  -- Walks in a row that settled nothing (gone, empty, timed out, errored). Each puts the repo
  -- off for FAIL_BACKOFF more, so a repo that always fails cannot hold the front of the walk.
  fails integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS candidates_checked_idx ON candidates (checked_at NULLS FIRST, seq);
CREATE INDEX IF NOT EXISTS candidates_walk_idx ON candidates (stars DESC NULLS LAST, walked_at NULLS FIRST, seq);

GRANT SELECT, INSERT, UPDATE, DELETE ON candidates TO index_crawler;
GRANT USAGE ON SEQUENCE candidates_seq_seq TO index_crawler;

-- Carry over every repo the crawler has read or kept. Gone ones leave again after two runs.
INSERT INTO candidates (key, name, source, discovered_at)
  SELECT lower(x), x, 'known', now()
  FROM crawl_state, jsonb_array_elements_text(cursor::jsonb) AS x
  WHERE key = 'repos:discovered' AND cursor IS NOT NULL AND jsonb_typeof(cursor::jsonb) = 'array'
  ON CONFLICT (key) DO NOTHING;
INSERT INTO candidates (key, name, source, discovered_at)
  SELECT substr(key, 6), coalesce(cursor::jsonb->>'name', substr(key, 6)), 'known', now()
  FROM crawl_state WHERE key LIKE 'repo:%' AND cursor IS NOT NULL
  ON CONFLICT (key) DO NOTHING;
