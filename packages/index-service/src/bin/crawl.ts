// Process entry point for the crawl job. Importing this file runs nothing: the
// guard below calls main() only when this file is the process's entry script.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Storage } from "@google-cloud/storage";
import { Pool } from "pg";
import { GcsBlobStore } from "../blobs.js";
import { crawl, type CrawlReport } from "../crawl.js";
import { GitHubClient } from "../github.js";
import { PostgresIndexRepository } from "../postgres.js";

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** Env: DATABASE_URL, GITHUB_TOKEN, ARCHIVE_BUCKET; optional GITHUB_CALL_BUDGET, CRAWL_DEADLINE_MS. The token is never logged. */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<CrawlReport> {
  const databaseUrl = required(env, "DATABASE_URL");
  const token = required(env, "GITHUB_TOKEN");
  const bucket = required(env, "ARCHIVE_BUCKET");
  const budget = positiveInt(env, "GITHUB_CALL_BUDGET", 4000);
  const deadlineMs = positiveInt(env, "CRAWL_DEADLINE_MS", 50 * 60_000);

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const report = await crawl({
      repo: new PostgresIndexRepository(pool),
      github: new GitHubClient({ token, budget }),
      blobs: new GcsBlobStore(new Storage(), bucket),
      fetch: globalThis.fetch,
      now: () => new Date(),
      deadlineMs,
    });
    console.log(JSON.stringify(report));
    return report;
  } finally {
    await pool.end();
  }
}

function isEntryScript(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryScript()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : "crawl failed");
    process.exitCode = 1;
  });
}
