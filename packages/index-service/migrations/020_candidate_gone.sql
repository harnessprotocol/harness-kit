-- A repo GitHub answers NOT_FOUND for. Its MCP Registry entries are not listed (curation REPO_GONE).
ALTER TABLE candidates ADD COLUMN gone boolean NOT NULL DEFAULT false;
