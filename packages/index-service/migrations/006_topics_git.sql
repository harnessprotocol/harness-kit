-- Narrows the git topic: "github" no longer counts, since most items name GitHub only as where
-- they live (17.9k of 78k items were tagged git). The column is regenerated from topicsSql() in
-- src/topics.ts; a test checks this file holds that expression exactly.
--
-- A generated column's expression cannot be altered in place, so the column and its index are
-- dropped and re-added. Every row is recomputed when this runs.
DROP INDEX IF EXISTS items_tags_idx;
ALTER TABLE items DROP COLUMN IF EXISTS tags;
ALTER TABLE items ADD COLUMN tags text[] GENERATED ALWAYS AS (
  array_remove(ARRAY[
    CASE WHEN (name || ' ' || description) ~* '\m(test|tests|testing|tdd|jest|pytest|vitest|e2e|unit tests)\M' THEN 'testing' END,
    CASE WHEN (name || ' ' || description) ~* '\m(code review|pr review|review|reviews|lint|linter|linting)\M' THEN 'code-review' END,
    CASE WHEN (name || ' ' || description) ~* '\m(frontend|front-end|react|vue|svelte|next\.js|nextjs|tailwind|css)\M' THEN 'frontend' END,
    CASE WHEN (name || ' ' || description) ~* '\m(design|figma|ux|typography|animation|animations)\M' THEN 'design' END,
    CASE WHEN (name || ' ' || description) ~* '\m(documentation|docs|readme|changelog|technical writing)\M' THEN 'docs' END,
    CASE WHEN (name || ' ' || description) ~* '\m(database|databases|sql|postgres|postgresql|mysql|sqlite|mongodb|redis|supabase)\M' THEN 'databases' END,
    CASE WHEN (name || ' ' || description) ~* '\m(browser|chrome|puppeteer|playwright|scraping|scraper|web scraping)\M' THEN 'browser' END,
    CASE WHEN (name || ' ' || description) ~* '\m(git|gitlab|pull request|pull requests|commit|commits|rebase|merge conflict|merge conflicts)\M' THEN 'git' END,
    CASE WHEN (name || ' ' || description) ~* '\m(devops|docker|kubernetes|k8s|terraform|deploy|deployment|ci/cd|aws|gcp|azure|cloudflare)\M' THEN 'devops' END,
    CASE WHEN (name || ' ' || description) ~* '\m(security|vulnerability|vulnerabilities|secrets|pentest|pentesting|oauth)\M' THEN 'security' END,
    CASE WHEN (name || ' ' || description) ~* '\m(memory|knowledge base|knowledge graph|notes)\M' THEN 'memory' END,
    CASE WHEN (name || ' ' || description) ~* '\m(data analysis|analytics|csv|pandas|spreadsheet|spreadsheets|excel|dashboard|dashboards)\M' THEN 'data' END,
    CASE WHEN (name || ' ' || description) ~* '\m(notion|slack|jira|linear|calendar|email|gmail|todo)\M' THEN 'productivity' END,
    CASE WHEN (name || ' ' || description) ~* '\m(ios|android|swiftui|kotlin|react native|expo|flutter)\M' THEN 'mobile' END,
    CASE WHEN (name || ' ' || description) ~* '\m(payments|payment|stripe|billing|invoice|invoices)\M' THEN 'payments' END
  ]::text[], NULL)
) STORED;
CREATE INDEX IF NOT EXISTS items_tags_idx ON items USING gin (tags);
