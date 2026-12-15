-- Advisory-listed malware blocks without a person's decision (specs/index-security-review SR-20):
-- the crawler blocks an MCP item whose npm or PyPI package OSV lists as malware. (Entries the
-- MCP Registry marks deleted are unlisted, not blocked.) This narrows migration 004's "never touches the blocklist": the crawler may
-- add an entry (INSERT ... ON CONFLICT DO NOTHING RETURNING, which needs SELECT on the conflict
-- columns), never change or remove one. Unblocking stays with `admin unblock`.
GRANT INSERT, SELECT (item_id, digest) ON blocklist TO index_crawler;
