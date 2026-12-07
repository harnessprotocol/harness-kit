#!/usr/bin/env node
// Deletes telemetry rows older than 400 days from the remote D1 database.
// Uses your own wrangler login; the repo stores no token. Run monthly.
//   node scripts/telemetry-prune.mjs
import { spawnSync } from "node:child_process";

const SQL = "DELETE FROM active WHERE day < date('now', '-400 days');";

const r = spawnSync(
  "wrangler",
  ["d1", "execute", "harness-kit-telemetry", "--remote", "--command", SQL],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
