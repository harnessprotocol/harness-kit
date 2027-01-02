-- Search by whole words of an item's name, repo and description. The `search` column of 001 reads
-- io.github.acme/pdf as one web address, so the words in an MCP server's name never match, and it
-- leaves the repo out. The expression is SEARCH_WORDS_SQL in src/postgres.ts; a test compares the
-- two. Stored, because a search for a common word would otherwise work it out for most of the
-- table. Adding it rewrites the table, and searches wait meanwhile (7 seconds for 110,000 rows on a laptop-sized machine).
ALTER TABLE items ADD COLUMN IF NOT EXISTS search_words tsvector GENERATED ALWAYS AS (
  to_tsvector('simple', regexp_replace(lower(CASE WHEN kind = 'mcp-server' THEN regexp_replace(name, '^(io\.github|[^./]+)\.', '', 'i') ELSE name END || ' ' || coalesce(repo, '') || ' ' || description), '[[:space:]!-/:-@[-`{-~]+', ' ', 'g'))
) STORED;
CREATE INDEX IF NOT EXISTS items_search_words_idx ON items USING gin (search_words);
