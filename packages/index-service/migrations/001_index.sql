-- NOTE: this file is edited in place ONLY until the first deploy. No environment has applied it
-- yet. After the first deploy, every schema change is a new numbered migration (004, 005, ...)
-- and this file must never change again.

CREATE TABLE IF NOT EXISTS items (
  id            text PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('plugin', 'skill', 'workflow', 'mcp-server')),
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  repo          text,
  path          text,
  sources       text[] NOT NULL DEFAULT '{}',
  license       text,
  stars         integer,
  first_seen    timestamptz NOT NULL,
  last_activity timestamptz,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'missing', 'delisted')),
  delist_reason text,
  excerpt       text,
  last_skip     jsonb,
  search        tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', name), 'A') || setweight(to_tsvector('simple', description), 'B')
  ) STORED
);
CREATE INDEX IF NOT EXISTS items_search_idx ON items USING gin (search);
CREATE INDEX IF NOT EXISTS items_status_kind_idx ON items (status, kind);

CREATE TABLE IF NOT EXISTS versions (
  n                bigserial PRIMARY KEY,
  item_id          text NOT NULL REFERENCES items (id),
  digest           text NOT NULL,
  commit           text,
  installed_digest text NOT NULL,
  files            integer NOT NULL,
  indexed_at       timestamptz NOT NULL,
  UNIQUE (item_id, digest)
);

CREATE TABLE IF NOT EXISTS scans (
  item_id    text NOT NULL,
  digest     text NOT NULL,
  report     jsonb NOT NULL,
  label      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, digest)
);

CREATE TABLE IF NOT EXISTS scan_queue (
  item_id     text NOT NULL,
  digest      text NOT NULL,
  archive_key text NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  claimed_at  timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, digest)
);

-- Single-row counter: seq is allocated in the same statement as the event insert, so a failed
-- insert rolls the counter back and seq stays gap-free and strictly increasing.
CREATE TABLE IF NOT EXISTS event_counter (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  n        bigint NOT NULL
);
INSERT INTO event_counter (only_row, n) VALUES (true, 0) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS events (
  seq     bigint PRIMARY KEY,
  at      timestamptz NOT NULL,
  type    text NOT NULL CHECK (type IN ('new-item', 'new-version', 'delisted', 'blocked', 'unblocked', 'missing')),
  item_id text NOT NULL,
  digest  text,
  reason  text
);

CREATE TABLE IF NOT EXISTS blocklist (
  item_id text NOT NULL,
  digest  text,
  reason  text NOT NULL,
  at      timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS blocklist_entry_idx ON blocklist (item_id, coalesce(digest, ''));

CREATE TABLE IF NOT EXISTS crawl_state (
  key        text PRIMARY KEY,
  etag       text,
  cursor     text,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS flags (
  key   text PRIMARY KEY,
  value boolean NOT NULL
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'index_scanner') THEN
    CREATE ROLE index_scanner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'index_reader') THEN
    CREATE ROLE index_reader NOLOGIN;
  END IF;
END
$$;

GRANT SELECT, UPDATE, DELETE ON scan_queue TO index_scanner;
GRANT INSERT ON scans TO index_scanner;

GRANT SELECT ON items, versions, scans, events, blocklist, flags TO index_reader;
