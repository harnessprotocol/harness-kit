#!/usr/bin/env node
// Prints active-user reports from the remote telemetry D1 database.
// Read only (SELECT). Uses your own wrangler login; the repo stores no token.
//   node scripts/telemetry-report.mjs      (or: pnpm telemetry:report)
// Database name: env TELEMETRY_D1_NAME, default harness-kit-telemetry.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { d1Query, explainWranglerError } from "./lib/d1.mjs";

// `day` is stored as YYYY-MM-DD, so a window of N days is day >= date('now', '-(N-1) days').
export function buildReportQueries() {
  const distinctSince = (offset) =>
    `SELECT app, COUNT(DISTINCT id) AS users FROM active ` +
    `WHERE day >= date('now', '${offset}') GROUP BY app ORDER BY app`;
  return [
    {
      name: "DAU",
      sql:
        "SELECT day, app, COUNT(DISTINCT id) AS users FROM active " +
        "WHERE day >= date('now', '-13 days') GROUP BY day, app ORDER BY day DESC, app",
    },
    { name: "WAU", sql: distinctSince("-6 days") },
    { name: "MAU", sql: distinctSince("-29 days") },
    {
      name: "version share",
      sql:
        "SELECT app, version, COUNT(DISTINCT id) AS users FROM active " +
        "WHERE day >= date('now', '-29 days') GROUP BY app, version ORDER BY app, users DESC, version",
    },
    {
      name: "app split",
      sql:
        "SELECT app, COUNT(DISTINCT id) AS users FROM active " +
        "WHERE day >= date('now', '-29 days') GROUP BY app ORDER BY users DESC, app",
    },
  ];
}

export function formatTable(rows) {
  if (rows.length === 0) return "(no rows)";
  const cols = Object.keys(rows[0]);
  const cell = (v) => String(v ?? "");
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals) => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(cols), line(widths.map((w) => "-".repeat(w))), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}

export function main() {
  try {
    for (const { name, sql } of buildReportQueries()) {
      console.log(`\n${name}\n${formatTable(d1Query(sql))}`);
    }
  } catch (err) {
    console.error(explainWranglerError(err));
    process.exit(1);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
