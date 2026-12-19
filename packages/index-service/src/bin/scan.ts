// Process entry point for the scan job. Importing this file runs nothing: the guard
// below calls main() only when this file is the process's entry script. Runs as the
// index_scanner database role and reads no source-host credential.
import { Storage } from "@google-cloud/storage";
import { GcsBlobStore } from "../blobs.js";
import { PostgresIndexRepository } from "../postgres.js";
import { runScanJob } from "../scan-job.js";
import { createPool, SHORT_STATEMENT_MS } from "../db.js";
import { isEntryScript, required } from "./util.js";

/** Env: DATABASE_URL, ARCHIVE_BUCKET; optional MAX_JOBS (default 200). */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<{ scanned: number; failed: number }> {
  const databaseUrl = required(env, "DATABASE_URL");
  const bucket = required(env, "ARCHIVE_BUCKET");
  const rawMax = env.MAX_JOBS;
  const maxJobs = rawMax === undefined || rawMax === "" ? 200 : Number(rawMax);
  if (!Number.isSafeInteger(maxJobs) || maxJobs <= 0) throw new Error("MAX_JOBS must be a positive integer");

  const pool = createPool(databaseUrl, { statementTimeoutMs: SHORT_STATEMENT_MS });
  try {
    const result = await runScanJob({
      repo: new PostgresIndexRepository(pool),
      blobs: new GcsBlobStore(new Storage(), bucket),
      maxJobs,
      fetch: globalThis.fetch,
    });
    // Exit code 0 even when failed > 0: not_scanned is a recorded outcome, not a job failure.
    console.log(JSON.stringify(result));
    return result;
  } finally {
    await pool.end();
  }
}

if (isEntryScript(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : "scan failed");
    process.exitCode = 1;
  });
}
