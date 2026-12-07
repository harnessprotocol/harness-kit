// Shared D1 access for the telemetry scripts (report, prune, migration apply).
// The repo has no root wrangler config, so `wrangler d1 execute <name>` cannot
// resolve a database by name. This helper looks the id up with `wrangler d1 list`,
// writes a throwaway config into a fresh temp dir, runs the query, and removes it.
// It reads and stores no token: it relies on your own `wrangler login`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_DB_NAME = "harness-kit-telemetry";

export function databaseName(env = process.env) {
  return env.TELEMETRY_D1_NAME || DEFAULT_DB_NAME;
}

export function buildWranglerConfig({ name, id }) {
  return {
    name: "harness-kit-telemetry-scripts",
    compatibility_date: "2024-01-01",
    d1_databases: [{ binding: "DB", database_name: name, database_id: id }],
  };
}

export function pickDatabaseId(listJson, name) {
  const hit = Array.isArray(listJson)
    ? listJson.find((d) => d && d.name === name)
    : undefined;
  const id = hit && (hit.uuid ?? hit.database_id ?? hit.id);
  if (!id) {
    throw new Error(
      `D1 database "${name}" not found in your Cloudflare account. ` +
        `Create it with "wrangler d1 create ${name}" or set TELEMETRY_D1_NAME.`,
    );
  }
  return id;
}

// Same invocation style as the CI workflows' `wrangler@latest`, via npx.
function wrangler(args) {
  return execFileSync("npx", ["--yes", "wrangler@latest", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

const NOT_LOGGED_IN = /not authenticated|wrangler login|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|\b10000\b/i;

export function explainWranglerError(err) {
  const text = `${err?.stderr ?? ""}${err?.stdout ?? ""}${err?.message ?? ""}`;
  return NOT_LOGGED_IN.test(text)
    ? "wrangler is not logged in. Run `npx wrangler login` and retry."
    : text.trim().split("\n").slice(-3).join("\n") || String(err);
}

function withConfig(run) {
  const name = databaseName();
  const id = pickDatabaseId(JSON.parse(wrangler(["d1", "list", "--json"])), name);
  const dir = mkdtempSync(join(tmpdir(), "hk-d1-"));
  try {
    const config = join(dir, "wrangler.json");
    writeFileSync(config, JSON.stringify(buildWranglerConfig({ name, id })));
    return run(config);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Returns the `results` rows of the (single) statement.
export function d1Query(sql) {
  return withConfig((config) => {
    const out = wrangler([
      "d1", "execute", "DB", "--config", config, "--remote", "--json", "--command", sql,
    ]);
    const parsed = JSON.parse(out);
    return (Array.isArray(parsed) ? parsed[0]?.results : parsed?.results) ?? [];
  });
}

// Applies a .sql file to the remote database.
export function d1ExecuteFile(file) {
  return withConfig((config) =>
    wrangler(["d1", "execute", "DB", "--config", config, "--remote", "--json", "--file", file]),
  );
}
