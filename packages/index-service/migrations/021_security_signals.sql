-- Security signals (specs/index-security, rollout step 1). One current row per item and an
-- append-only row each time a tier changes. Derived from stored data, so safe to rebuild.
-- No public surface: only an operator reads or writes these, so no role is granted anything.
CREATE TABLE IF NOT EXISTS security_signals (
  item_id     text PRIMARY KEY REFERENCES items (id),
  digest      text,
  exposure    text NOT NULL,
  evidence    text NOT NULL,
  source      text NOT NULL,
  remote      boolean NOT NULL,
  reasons     jsonb NOT NULL,
  computed_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS security_signal_history (
  n       bigserial PRIMARY KEY,
  item_id text NOT NULL,
  at      timestamptz NOT NULL,
  was     jsonb NOT NULL,
  now     jsonb NOT NULL,
  reasons jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS security_signal_history_item_idx ON security_signal_history (item_id, n);

-- What the MCP Registry lists for an entry, before install validation drops what it cannot run:
-- templated or plain http remotes, and cargo, OCI and mcpb packages. The crawler writes it.
CREATE TABLE IF NOT EXISTS mcp_offers (
  item_id  text PRIMARY KEY REFERENCES items (id),
  remotes  integer NOT NULL,
  packages integer NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON mcp_offers TO index_crawler;
