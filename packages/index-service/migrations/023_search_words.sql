-- Search by whole words of an item's name, repo and description. The `search` column of 001 reads
-- io.github.acme/pdf as one web address, so the words in an MCP server's name never match, and it
-- leaves the repo out. An index on the expression (SEARCH_WORDS_SQL in src/postgres.ts, which a
-- test compares with this file) needs no table rewrite, so searches keep working while it builds.
CREATE INDEX IF NOT EXISTS items_search_words_idx ON items USING gin (
  to_tsvector('simple', regexp_replace(lower(CASE WHEN kind = 'mcp-server' THEN regexp_replace(name, '^(io\.github|[^./]+)\.', '', 'i') ELSE name END || ' ' || coalesce(repo, '') || ' ' || description), '[[:space:]!-/:-@[-`{-~]+', ' ', 'g'))
);
