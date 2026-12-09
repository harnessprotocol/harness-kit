// Process entry point for the signer job. Importing this file runs nothing: the guard below
// calls main() only when this file is the process's entry script. Runs as the index_signer
// database role, the only identity allowed to use the KMS signing key, and reads no
// source-host credential. Logs counts only, never a payload or a signature.
import { KeyManagementServiceClient } from "@google-cloud/kms";
import { PostgresIndexRepository } from "../postgres.js";
import { KmsSigner, runSignJob } from "../signing.js";
import type { SignJobResult } from "../signing.js";
import { createPool, SHORT_STATEMENT_MS } from "../db.js";
import { isEntryScript, required } from "./util.js";

/** Env: DATABASE_URL, KMS_KEY_VERSION (full cryptoKeyVersions resource name). */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<SignJobResult> {
  const databaseUrl = required(env, "DATABASE_URL");
  const keyVersion = required(env, "KMS_KEY_VERSION");
  if (!/^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+\/cryptoKeyVersions\/[^/]+$/.test(keyVersion)) {
    throw new Error("KMS_KEY_VERSION must be a full cryptoKeyVersions resource name");
  }

  const pool = createPool(databaseUrl, { statementTimeoutMs: SHORT_STATEMENT_MS });
  try {
    const result = await runSignJob({
      repo: new PostgresIndexRepository(pool),
      signer: await KmsSigner.create(keyVersion, new KeyManagementServiceClient()),
    });
    console.log(JSON.stringify(result));
    return result;
  } finally {
    await pool.end();
  }
}

if (isEntryScript(import.meta.url)) {
  main()
    .then((result) => {
      // Fail the run so the scheduler alerts; the next run retries the failed versions.
      if (result.versionsFailed > 0) process.exitCode = 1;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? (error.stack ?? error.message) : "sign failed");
      process.exitCode = 1;
    });
}
