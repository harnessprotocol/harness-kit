#!/usr/bin/env node
// Prints marketplace usage: who browses harnesskit.ai/marketplace, what they search and open,
// and which versions the CLI requests, with the maintainer's own traffic (you and your agents) split out.
// Read only (SELECT). Uses your own gcloud login and the `bq` CLI; the repo stores no token.
//   node scripts/marketplace-report.mjs [--days N] [--no-mark]   (or: pnpm marketplace:report)
//
// Data: a Cloud Logging sink copies index-api request logs to BigQuery, and a scheduled query
// rolls them up daily at 03:00 UTC (augustino-platform, stacks/harness-index/usage.tf). So the
// report runs through yesterday. Page views without an API call are in Cloudflare Web Analytics.
//
// Own traffic is any request from a network (IPv4 address or IPv6 /64) that loaded the site
// from localhost or ran this report. Each run sends one request to the index from this machine
// so its network is learned; --no-mark skips it.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_PROJECT = "augustino-platform";
export const DEFAULT_DATASET = "index_usage";
export const DEFAULT_INDEX_URL = "https://index-api-4w223y4jzq-uc.a.run.app";
export const REPORT_USER_AGENT = "harness-kit-report";

export function parseArgs(argv) {
  const opts = { days: 28, mark: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-mark") opts.mark = false;
    else if (arg === "--days") {
      const n = Number(argv[(i += 1)]);
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error("--days takes a whole number from 1 to 3650");
      opts.days = n;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

export function config(env = process.env) {
  const project = env.MARKETPLACE_BQ_PROJECT || DEFAULT_PROJECT;
  const dataset = env.MARKETPLACE_BQ_DATASET || DEFAULT_DATASET;
  for (const [name, value] of [["project", project], ["dataset", dataset]]) {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`bad BigQuery ${name}: ${value}`);
  }
  return { project, dataset, indexUrl: env.HARNESS_KIT_INDEX_URL || DEFAULT_INDEX_URL };
}

/** Percent-decoded text, or the input as is when it is not valid percent-encoding. */
export function decode(text, { plusIsSpace = false } = {}) {
  const raw = plusIsSpace ? String(text).replace(/\+/g, " ") : String(text);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildReportQueries({ project, dataset, days }) {
  const t = (name) => `\`${project}.${dataset}.${name}\``;
  const since = `day >= DATE_SUB(CURRENT_DATE(), INTERVAL ${Number(days)} DAY)`;
  const others = (client, action) => `IF(NOT own AND client = '${client}' AND action = '${action}'`;
  return [
    {
      name: "daily",
      columns: ["day", "browsers", "searches", "item_views", "cli_visitors", "install_requests", "scripts_bots", "you"],
      title: "Daily requests and visitors by client, excluding your networks from external counts",
      sql:
        `SELECT CAST(day AS STRING) AS day, ` +
        `SUM(${others("browser", "all")}, visitors, 0)) AS browsers, ` +
        `SUM(${others("browser", "search")}, requests, 0)) AS searches, ` +
        `SUM(${others("browser", "item")}, requests, 0)) AS item_views, ` +
        `SUM(${others("cli", "all")}, visitors, 0)) AS cli_visitors, ` +
        `SUM(${others("cli", "install")}, requests, 0)) AS install_requests, ` +
        `SUM(IF(NOT own AND client IN ('script', 'bot') AND action = 'all', requests, 0)) AS scripts_bots, ` +
        `SUM(IF(own AND action = 'all', requests, 0)) AS you ` +
        `FROM ${t("daily")} WHERE ${since} GROUP BY day ORDER BY day DESC`,
    },
    {
      name: "items",
      columns: ["item", "views", "install_requests"],
      title: "Most opened items (others)",
      sql:
        `SELECT item, SUM(IF(action = 'item', requests, 0)) AS views, ` +
        `SUM(IF(action = 'install', requests, 0)) AS install_requests ` +
        `FROM ${t("daily_items")} WHERE ${since} AND NOT own GROUP BY item ` +
        `ORDER BY views + install_requests DESC, item LIMIT 20`,
    },
    {
      name: "searches",
      columns: ["query", "searches"],
      title: "Top searches (others)",
      sql:
        `SELECT query, SUM(requests) AS searches FROM ${t("daily_searches")} ` +
        `WHERE ${since} AND NOT own GROUP BY query ORDER BY searches DESC, query LIMIT 20`,
    },
    {
      name: "own",
      columns: ["client", "requests"],
      title: "You and your agents, by client",
      sql:
        `SELECT client, SUM(requests) AS requests FROM ${t("daily")} ` +
        `WHERE ${since} AND own AND action = 'all' GROUP BY client ORDER BY requests DESC`,
    },
  ];
}

/** Decodes ids and search text for display. */
export function present(name, rows) {
  if (name === "items") return rows.map((r) => ({ ...r, item: decode(r.item) }));
  if (name === "searches") return rows.map((r) => ({ ...r, query: decode(r.query, { plusIsSpace: true }) }));
  return rows;
}

/** `bq --format=json` sorts keys, so the columns come from the query, not the rows. */
export function formatTable(rows, cols = rows.length ? Object.keys(rows[0]) : []) {
  if (rows.length === 0) return "(no rows)";
  const cell = (v) => String(v ?? "");
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals) => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(cols), line(widths.map((w) => "-".repeat(w))), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}

export function totals(daily) {
  const sum = (key) => daily.reduce((n, r) => n + Number(r[key] ?? 0), 0);
  return { searches: sum("searches"), item_views: sum("item_views"), install_requests: sum("install_requests"), you: sum("you") };
}

function bqQuery(sql, project) {
  const out = execFileSync(
    "bq",
    ["--project_id", project, "query", "--use_legacy_sql=false", "--format=json", "--quiet", "--max_rows=1000", sql],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return out.trim() ? JSON.parse(out) : [];
}

/** One request so the rollup learns this machine's network as own. Failure is not fatal. */
export async function markOwnNetwork(indexUrl, request = fetch) {
  try {
    const res = await request(`${indexUrl.replace(/\/+$/, "")}/health`, {
      headers: { "user-agent": REPORT_USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  let cfg;
  try {
    opts = parseArgs(argv);
    cfg = config();
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (opts.mark && !(await markOwnNetwork(cfg.indexUrl))) {
    console.error("Could not reach the index to mark this network as yours; the report still runs.");
  }
  try {
    const results = {};
    for (const q of buildReportQueries({ ...cfg, days: opts.days })) {
      results[q.name] = present(q.name, bqQuery(q.sql, cfg.project));
      console.log(`\n${q.title}\n${formatTable(results[q.name], q.columns)}`);
    }
    const sum = totals(results.daily);
    console.log(
      `\n${results.daily.length} populated days in the last ${opts.days} days through yesterday (UTC): ${sum.searches} searches, ${sum.item_views} item views, ` +
        `${sum.install_requests} CLI version requests by others, before approval or writing. ${sum.you} requests from you and your agents.`,
    );
    console.log("Page views: Cloudflare dashboard, harnesskit.ai, Web Analytics (cannot separate your own visits).");
  } catch (err) {
    const detail = String(err.stderr || err.message || err);
    if (err.code === "ENOENT") {
      console.error("The bq CLI was not found. It ships with the Google Cloud SDK.");
    } else if (/Not found: Table/i.test(detail)) {
      console.error(`No usage tables in ${cfg.project}.${cfg.dataset} yet. Apply stacks/harness-index in augustino-platform.`);
    } else if (/auth|credential|login/i.test(detail)) {
      console.error("BigQuery refused the request. Run: gcloud auth login");
    } else {
      console.error(detail);
    }
    process.exit(1);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
