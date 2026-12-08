#!/usr/bin/env node
// Deletes telemetry rows older than 400 days from the remote D1 database.
// Uses your own wrangler login; the repo stores no token. Run monthly.
// Resolves the database by name through scripts/lib/d1.mjs (env TELEMETRY_D1_NAME,
// default harness-kit-telemetry), since the repo has no root wrangler config.
//   node scripts/telemetry-prune.mjs
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { d1Query, explainWranglerError } from "./lib/d1.mjs";

export const SQL = "DELETE FROM active WHERE day < date('now', '-400 days');";

export function main() {
  try {
    d1Query(SQL);
    console.log("Pruned telemetry rows older than 400 days.");
  } catch (err) {
    console.error(explainWranglerError(err));
    process.exit(1);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
