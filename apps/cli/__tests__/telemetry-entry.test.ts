import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cliRoot = fileURLToPath(new URL("..", import.meta.url));
const distEntry = join(cliRoot, "dist", "index.js");

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const mtime = entry.isDirectory() ? newestMtime(path) : statSync(path).mtimeMs;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

function distIsFresh(): boolean {
  try {
    return (
      statSync(distEntry).mtimeMs >=
      Math.max(newestMtime(join(cliRoot, "src")), statSync(join(cliRoot, "tsup.config.ts")).mtimeMs)
    );
  } catch {
    return false;
  }
}

/**
 * Entry-level proof against the locally built CLI (not a release build: a plain `pnpm build` never sends). The sender and hook decisions are tested in telemetry.test.ts and telemetry-hook.test.ts with telemetry NOT opted
 * out: --help, --version, usage errors and `telemetry status` must not reach the
 * sender. The sender writes its state file (ID, notice) before any send, so an
 * absent ~/.harness proves nothing was attempted. No network is touched.
 */
describe("telemetry never runs for help, version, usage errors or the telemetry command", () => {
  let home: string;

  function cli(args: string[]) {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    for (const k of ["CI", "VITEST", "NODE_ENV", "DO_NOT_TRACK", "HARNESS_TELEMETRY"]) delete env[k];
    return spawnSync(process.execPath, [distEntry, ...args], { env, encoding: "utf8", timeout: 20_000 });
  }

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "hk-telemetry-home-"));
    if (!distIsFresh()) {
      execFileSync("pnpm", ["build"], { cwd: cliRoot, stdio: "pipe", timeout: 120_000 });
    }
  }, 180_000);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("--version prints only the version", () => {
    const pkg = JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8"));
    const r = cli(["--version"]);
    expect(r.stdout.trim()).toBe(pkg.version);
    expect(r.stderr).toBe("");
    expect(existsSync(join(home, ".harness"))).toBe(false);
  });

  it("--help prints no notice and creates no state", () => {
    const r = cli(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(existsSync(join(home, ".harness"))).toBe(false);
  });

  it("a usage error prints no notice and creates no state", () => {
    const r = cli(["validate", "--no-such-flag"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).not.toContain("anonymous");
    expect(existsSync(join(home, ".harness"))).toBe(false);
  });

  it("telemetry status prints no notice and creates no state", () => {
    const r = cli(["telemetry", "status"]);
    expect(r.status).toBe(0);
    // A plain local build is not a release build (no HARNESS_RELEASE=1 at build time).
    expect(r.stdout).toContain("disabled (dev-build)");
    expect(r.stderr).toBe("");
    expect(existsSync(join(home, ".harness"))).toBe(false);
  });
});
