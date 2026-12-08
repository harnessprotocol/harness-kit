// Process entry point for the scan job. Importing this file runs nothing: the guard
// below calls main() only when this file is the process's entry script. Runs as the
// index_scanner database role and reads no source-host credential.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Storage } from "@google-cloud/storage";
import { Pool } from "pg";
import { GcsBlobStore } from "../blobs.js";
import { PostgresIndexRepository } from "../postgres.js";
import { runScanJob } from "../scan-job.js";

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** Env: DATABASE_URL, ARCHIVE_BUCKET; optional MAX_JOBS (default 200). */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<{ scanned: number; failed: number }> {
  const databaseUrl = required(env, "DATABASE_URL");
  const bucket = required(env, "ARCHIVE_BUCKET");
  const rawMax = env.MAX_JOBS;
  const maxJobs = rawMax === undefined || rawMax === "" ? 200 : Number(rawMax);
  if (!Number.isSafeInteger(maxJobs) || maxJobs <= 0) throw new Error("MAX_JOBS must be a positive integer");

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const result = await runScanJob({
      repo: new PostgresIndexRepository(pool),
      blobs: new GcsBlobStore(new Storage(), bucket),
      maxJobs,
    });
    // Exit code 0 even when failed > 0: not_scanned is a recorded outcome, not a job failure.
    console.log(JSON.stringify(result));
    return result;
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
    console.error(error instanceof Error ? (error.stack ?? error.message) : "scan failed");
    process.exitCode = 1;
  });
}
