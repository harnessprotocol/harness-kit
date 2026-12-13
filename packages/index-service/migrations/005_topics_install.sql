-- Topic tags and install data for the marketplace.
--
-- tags: derived from name and description by whole-word keyword match. The expression is built by
-- topicsSql() in src/topics.ts, and a test checks this file holds it exactly. Being a generated
-- column, it fills for every existing row when this runs and stays current on every write.
--
-- install: validated install facts the crawler found (a plugin's marketplace, an MCP server's
-- remotes and packages). Null when there are none. Consumers still validate before building a
-- command: this is third-party data.
ALTER TABLE items ADD COLUMN IF NOT EXISTS tags text[] GENERATED ALWAYS AS (
  array_remove(ARRAY[
    CASE WHEN (name || ' ' || description) ~* '\m(test|tests|testing|tdd|jest|pytest|vitest|e2e|unit tests)\M' THEN 'testing' END,
    CASE WHEN (name || ' ' || description) ~* '\m(code review|pr review|review|reviews|lint|linter|linting)\M' THEN 'code-review' END,
    CASE WHEN (name || ' ' || description) ~* '\m(frontend|front-end|react|vue|svelte|next\.js|nextjs|tailwind|css)\M' THEN 'frontend' END,
    CASE WHEN (name || ' ' || description) ~* '\m(design|figma|ux|typography|animation|animations)\M' THEN 'design' END,
    CASE WHEN (name || ' ' || description) ~* '\m(documentation|docs|readme|changelog|technical writing)\M' THEN 'docs' END,
    CASE WHEN (name || ' ' || description) ~* '\m(database|databases|sql|postgres|postgresql|mysql|sqlite|mongodb|redis|supabase)\M' THEN 'databases' END,
    CASE WHEN (name || ' ' || description) ~* '\m(browser|chrome|puppeteer|playwright|scraping|scraper|web scraping)\M' THEN 'browser' END,
    CASE WHEN (name || ' ' || description) ~* '\m(git|github|gitlab|pull request|pull requests|commit|commits)\M' THEN 'git' END,
    CASE WHEN (name || ' ' || description) ~* '\m(devops|docker|kubernetes|k8s|terraform|deploy|deployment|ci/cd|aws|gcp|azure|cloudflare)\M' THEN 'devops' END,
    CASE WHEN (name || ' ' || description) ~* '\m(security|vulnerability|vulnerabilities|secrets|pentest|pentesting|oauth)\M' THEN 'security' END,
    CASE WHEN (name || ' ' || description) ~* '\m(memory|knowledge base|knowledge graph|notes)\M' THEN 'memory' END,
    CASE WHEN (name || ' ' || description) ~* '\m(data analysis|analytics|csv|pandas|spreadsheet|spreadsheets|excel|dashboard|dashboards)\M' THEN 'data' END,
    CASE WHEN (name || ' ' || description) ~* '\m(notion|slack|jira|linear|calendar|email|gmail|todo)\M' THEN 'productivity' END,
    CASE WHEN (name || ' ' || description) ~* '\m(ios|android|swiftui|kotlin|react native|expo|flutter)\M' THEN 'mobile' END,
    CASE WHEN (name || ' ' || description) ~* '\m(payments|payment|stripe|billing|invoice|invoices)\M' THEN 'payments' END
  ]::text[], NULL)
) STORED;
ALTER TABLE items ADD COLUMN IF NOT EXISTS install jsonb;

CREATE INDEX IF NOT EXISTS items_tags_idx ON items USING gin (tags);
CREATE INDEX IF NOT EXISTS items_first_seen_idx ON items (first_seen DESC);
