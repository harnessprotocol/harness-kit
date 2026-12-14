-- The listing bar (specs/index-quality). The batched check now also records when a repo was last
-- pushed, whether it is archived and whether it carries one of the topics the sweep searches.
-- `watch` holds why a repo is watched and not walked (below-bar, quiet, archived); null when it
-- is walked. Source 'mcp' marks a repo only an MCP registry entry names: checked, never walked.
ALTER TABLE candidates
  ADD COLUMN IF NOT EXISTS pushed_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS topical boolean,
  ADD COLUMN IF NOT EXISTS watch text;

-- Migration 016 gave every known repo the day it ran as its first sighting, which would make all
-- of them look young under the bar. The earliest first_seen of a repo's items is the truer date.
-- This moves dates only; it lists and unlists nothing.
UPDATE candidates c SET discovered_at = f.first
  FROM (SELECT lower(repo) AS key, min(first_seen) AS first FROM items WHERE repo IS NOT NULL AND id LIKE 'gh:%' GROUP BY lower(repo)) f
  WHERE c.key = f.key AND f.first < c.discovered_at;
