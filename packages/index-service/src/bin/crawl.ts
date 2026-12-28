// Process entry point for the crawl job. Importing this file runs nothing: the
// guard below calls main() only when this file is the process's entry script.
import { Storage } from "@google-cloud/storage";
import { GcsBlobStore } from "../blobs.js";
import { R2ImageStore } from "../covers.js";
import { crawl, LISTED_OVERDUE_MS, SEARCH_SHARE_MS, type CrawlReport } from "../crawl.js";
import { GitHubClient } from "../github.js";
import { PostgresIndexRepository } from "../postgres.js";
import { createPool, LONG_STATEMENT_MS } from "../db.js";
import { isEntryScript, required } from "./util.js";

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

const IMAGE_VARS = ["IMAGE_ENDPOINT", "IMAGE_BUCKET", "IMAGE_ACCESS_KEY_ID", "IMAGE_SECRET_ACCESS_KEY", "IMAGE_PUBLIC_URL"] as const;

/** All five or none: with none, no picture is copied. A partial set is a mistake, not "off". */
export function imageStore(env: NodeJS.ProcessEnv): R2ImageStore | undefined {
  if (IMAGE_VARS.every((name) => !env[name])) return undefined;
  const [endpoint, bucket, accessKeyId, secretAccessKey, publicUrl] = IMAGE_VARS.map((name) => required(env, name)) as [string, string, string, string, string];
  return new R2ImageStore({ endpoint: endpoint.replace(/\/+$/, ""), bucket, accessKeyId, secretAccessKey, publicUrl: publicUrl.replace(/\/+$/, "") });
}

/** What to log when listed repos go unchecked: every run can succeed while the listings go stale. */
export function overdueWarning(report: CrawlReport): string | undefined {
  if (!report.listed || report.listed.overdue === 0) return undefined;
  return `${report.listed.overdue} of ${report.listed.repos} listed repos were not checked for ${LISTED_OVERDUE_MS / 3600_000} hours`;
}

/** Env: DATABASE_URL, GITHUB_TOKEN, ARCHIVE_BUCKET; optional IMAGE_* (imageStore above), GITHUB_CALL_BUDGET, CRAWL_DEADLINE_MS, CRAWL_SEARCH_MS. The token is never logged. */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<CrawlReport> {
  const databaseUrl = required(env, "DATABASE_URL");
  const token = required(env, "GITHUB_TOKEN");
  const bucket = required(env, "ARCHIVE_BUCKET");
  const budget = positiveInt(env, "GITHUB_CALL_BUDGET", 4000);
  // The job's task timeout is 60 minutes. The deadline is checked between repos, so one slow
  // repo can run past it: 50 minutes left too little room (the 2026-12-11 run was killed).
  const deadlineMs = positiveInt(env, "CRAWL_DEADLINE_MS", 40 * 60_000);
  const searchShareMs = positiveInt(env, "CRAWL_SEARCH_MS", SEARCH_SHARE_MS);
  // A rate-limit wait that would end past the deadline is not waited out: the run stops instead.
  const waitUntil = Date.now() + deadlineMs;

  const images = imageStore(env);

  const pool = createPool(databaseUrl, { statementTimeoutMs: LONG_STATEMENT_MS });
  try {
    const report = await crawl({
      repo: new PostgresIndexRepository(pool),
      github: new GitHubClient({ token, budget, waitUntil }),
      blobs: new GcsBlobStore(new Storage(), bucket),
      ...(images ? { images } : {}),
      fetch: globalThis.fetch,
      now: () => new Date(),
      deadlineMs,
      searchShareMs,
    });
    console.log(JSON.stringify(report));
    const warning = overdueWarning(report);
    if (warning !== undefined) console.warn(JSON.stringify({ severity: "WARNING", message: warning }));
    return report;
  } finally {
    await pool.end();
  }
}

if (isEntryScript(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : "crawl failed");
    process.exitCode = 1;
  });
}
