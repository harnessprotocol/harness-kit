import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BINS = ["index", "migrate", "crawl", "scan", "sign", "admin", "server"] as const;

let outDir = "";

beforeAll(() => {
  // A scratch directory inside the package so node_modules still resolves, and so the
  // layout matches dist/ (one level below the package root, next to migrations/).
  outDir = mkdtempSync(join(root, ".bins-test-"));
  const build = spawnSync("pnpm", ["exec", "tsup", "--out-dir", outDir], { cwd: root, encoding: "utf8" });
  if (build.status !== 0) throw new Error(`tsup failed:\n${build.stdout}\n${build.stderr}`);
}, 120_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

function scrubbedEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "" };
}

describe("built bins", () => {
  it.each(BINS)("dist/%s.js exists", (bin) => {
    expect(existsSync(join(outDir, `${bin}.js`))).toBe(true);
  });

  it.each(BINS)("importing %s has no side effects", (bin) => {
    const url = pathToFileURL(join(outDir, `${bin}.js`)).href;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)});`], {
      cwd: root,
      env: scrubbedEnv(),
      encoding: "utf8",
      timeout: 5000,
    });
    // A timeout (a live socket, timer or pool) sets result.error and a null status.
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it("migrate run as a process fails on the missing DATABASE_URL, not on a module error", () => {
    const result = spawnSync(process.execPath, [join(outDir, "migrate.js")], {
      cwd: root,
      env: scrubbedEnv(),
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("DATABASE_URL is required");
    expect(result.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
  });
});

/** Relative imports and re-exports of a source file, resolved to .ts paths. */
function localImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    found.push(resolve(dirname(file), match[1].replace(/\.js$/, ".ts")));
  }
  return found;
}

function closure(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const next of localImports(file)) {
      if (existsSync(next)) queue.push(next);
    }
  }
  return [...seen];
}

describe("scan job import closure", () => {
  it("reaches the scan job's own modules", () => {
    const names = closure(join(root, "src/bin/scan.ts")).map((f) => f.slice(root.length + 1));
    expect(names).toContain("src/scan-job.ts");
    expect(names).toContain("src/postgres.ts");
  });

  it("never names GITHUB_TOKEN in any file the scan job imports", () => {
    for (const file of closure(join(root, "src/bin/scan.ts"))) {
      expect(readFileSync(file, "utf8"), file).not.toContain("GITHUB_TOKEN");
    }
  });
});
