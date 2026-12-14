-- The sweep's work list: each search query split into ranges (file size in bytes for code
-- search, days since 1970 for repo search) small enough that GitHub returns every result.
-- `page` is the next page to read, so a stopped run resumes where it was. A range that cannot
-- be split and still holds more than a search returns is read as far as it goes and kept as
-- `truncated`. A query's cycle restarts a week after its last slice settles.
CREATE TABLE IF NOT EXISTS sweep_slices (
  query      text NOT NULL,
  lo         bigint NOT NULL,
  hi         bigint NOT NULL,
  page       integer NOT NULL DEFAULT 1,
  total      integer,
  state      text NOT NULL CHECK (state IN ('pending', 'done', 'truncated')),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (query, lo)
);
CREATE INDEX IF NOT EXISTS sweep_slices_pending_idx ON sweep_slices (query, lo) WHERE state = 'pending';

GRANT SELECT, INSERT, UPDATE, DELETE ON sweep_slices TO index_crawler;
