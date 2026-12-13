// Topic tags, derived from an item's name and description by whole-word keyword match.
// Postgres computes them in a generated column (latest: migrations/006_topics_git.sql); the memory
// repository uses topicTags() below. topicsSql() builds the column expression, and a test checks
// that the migration holds exactly that expression, so the two cannot drift. Changing this list
// therefore needs a new migration that drops and re-adds the column, and the test's MIGRATION path
// pointed at it.

export interface Topic {
  tag: string;
  words: readonly string[];
}

export const TOPICS: readonly Topic[] = [
  { tag: "testing", words: ["test", "tests", "testing", "tdd", "jest", "pytest", "vitest", "e2e", "unit tests"] },
  { tag: "code-review", words: ["code review", "pr review", "review", "reviews", "lint", "linter", "linting"] },
  { tag: "frontend", words: ["frontend", "front-end", "react", "vue", "svelte", "next.js", "nextjs", "tailwind", "css"] },
  { tag: "design", words: ["design", "figma", "ux", "typography", "animation", "animations"] },
  { tag: "docs", words: ["documentation", "docs", "readme", "changelog", "technical writing"] },
  { tag: "databases", words: ["database", "databases", "sql", "postgres", "postgresql", "mysql", "sqlite", "mongodb", "redis", "supabase"] },
  { tag: "browser", words: ["browser", "chrome", "puppeteer", "playwright", "scraping", "scraper", "web scraping"] },
  { tag: "git", words: ["git", "gitlab", "pull request", "pull requests", "commit", "commits", "rebase", "merge conflict", "merge conflicts"] },
  { tag: "devops", words: ["devops", "docker", "kubernetes", "k8s", "terraform", "deploy", "deployment", "ci/cd", "aws", "gcp", "azure", "cloudflare"] },
  { tag: "security", words: ["security", "vulnerability", "vulnerabilities", "secrets", "pentest", "pentesting", "oauth"] },
  { tag: "memory", words: ["memory", "knowledge base", "knowledge graph", "notes"] },
  { tag: "data", words: ["data analysis", "analytics", "csv", "pandas", "spreadsheet", "spreadsheets", "excel", "dashboard", "dashboards"] },
  { tag: "productivity", words: ["notion", "slack", "jira", "linear", "calendar", "email", "gmail", "todo"] },
  { tag: "mobile", words: ["ios", "android", "swiftui", "kotlin", "react native", "expo", "flutter"] },
  { tag: "payments", words: ["payments", "payment", "stripe", "billing", "invoice", "invoices"] },
];

export const TOPIC_TAGS: ReadonlySet<string> = new Set(TOPICS.map((t) => t.tag));

// Every regex metacharacter, backslash included, is escaped; the same escapes hold in JS and Postgres
// regexes. A test keeps words to [a-z0-9 ./-], so no word can carry a quote into the SQL string.
const escape = (w: string): string => w.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const alternation = (t: Topic): string => t.words.map(escape).join("|");

const JS_PATTERNS = TOPICS.map((t) => ({ tag: t.tag, re: new RegExp(`(?<![a-z0-9_])(?:${alternation(t)})(?![a-z0-9_])`, "i") }));

/** Tags in TOPICS order. Matches the generated column for ASCII text. */
export function topicTags(name: string, description: string): string[] {
  const text = `${name} ${description}`;
  return JS_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.tag);
}

/**
 * The generated column's expression. `\m` and `\M` are Postgres word-start and word-end;
 * they equal the lookarounds above on ASCII letters, digits and `_`.
 */
export function topicsSql(): string {
  const cases = TOPICS.map((t) => `    CASE WHEN (name || ' ' || description) ~* '\\m(${alternation(t)})\\M' THEN '${t.tag}' END`);
  return `array_remove(ARRAY[\n${cases.join(",\n")}\n  ]::text[], NULL)`;
}
