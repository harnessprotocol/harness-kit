import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { TELEMETRY_FIELDS, buildEvent, validateEvent } from "../src/telemetry/index.js";
import { onRequestPost } from "../../../functions/t";

const ID = "3f2b8c1e-9a4d-4e6b-8c7a-1d2e3f4a5b6c";
const here = dirname(fileURLToPath(import.meta.url));
const DOCS = readFileSync(join(here, "../../../website/content/docs/telemetry.md"), "utf8");

const full = () => buildEvent({ id: ID, app: "cli", version: "0.4.2", platform: "darwin", arch: "arm64" });

describe("telemetry contract: client, server and docs", () => {
  it("buildEvent keys equal TELEMETRY_FIELDS", () => {
    expect([...Object.keys(full())].sort()).toEqual([...TELEMETRY_FIELDS].sort());
  });

  it("the server accepts exactly TELEMETRY_FIELDS: full event ok, each missing field and any extra field rejected", () => {
    expect(validateEvent(full()).ok).toBe(true);
    for (const f of TELEMETRY_FIELDS) {
      const e: Record<string, unknown> = { ...full() };
      delete e[f];
      expect(validateEvent(e).ok, `missing ${f}`).toBe(false);
    }
    expect(validateEvent({ ...full(), extra: "x" }).ok).toBe(false);
  });

  it("every os and arch value buildEvent can emit is accepted; outside values are rejected", () => {
    const platforms = ["darwin", "linux", "win32", "freebsd", "aix", "sunos", "android", ""];
    const arches = ["x64", "arm64", "ia32", "arm", "ppc64", "riscv64", ""];
    const oses = new Set<string>();
    const archs = new Set<string>();
    for (const platform of platforms) {
      for (const arch of arches) {
        for (const app of ["cli", "desktop"] as const) {
          const e = buildEvent({ id: ID, app, version: "1.0.0", platform, arch });
          oses.add(e.os);
          archs.add(e.arch);
          expect(validateEvent(e).ok, `${app} ${platform} ${arch}`).toBe(true);
        }
      }
    }
    expect([...oses].sort()).toEqual(["darwin", "linux", "other", "win32"]);
    expect([...archs].sort()).toEqual(["arm64", "other", "x64"]);
    expect(validateEvent({ ...full(), os: "freebsd" }).ok).toBe(false);
    expect(validateEvent({ ...full(), arch: "ia32" }).ok).toBe(false);
    expect(validateEvent({ ...full(), app: "web" }).ok).toBe(false);
  });

  it("the docs page names every field, opt-out variable and the off command in backticks", () => {
    for (const f of TELEMETRY_FIELDS) expect(DOCS, f).toContain(`\`${f}\``);
    for (const s of ["DO_NOT_TRACK", "HARNESS_TELEMETRY"]) expect(DOCS, s).toMatch(new RegExp(`\`${s}[=\`]`));
    expect(DOCS).toContain("`harness-kit telemetry off`");
  });

  it("the real handler accepts a body built by buildEvent", async () => {
    const calls: unknown[][] = [];
    const db = {
      prepare: () => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            calls.push(args);
            return { success: true };
          },
        }),
      }),
    };
    const request = new Request("https://example.test/t", {
      method: "POST",
      headers: { "CF-Connecting-IP": "203.0.113.77" },
      body: JSON.stringify(full()),
    });
    const res = await (onRequestPost as any)({ request, env: { TELEMETRY_DB: db } });
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(1)).toEqual([ID, "cli", "0.4.2", "darwin", "arm64"]);
  });
});

describe("validator hardening", () => {
  it("rejects an object that inherits valid fields from its prototype", () => {
    const inherited = Object.create(full());
    expect(validateEvent(inherited).ok).toBe(false);
  });

  it("accepts a 40-character version and rejects 41", () => {
    const v40 = "1.0.0-" + "a".repeat(34);
    expect(v40).toHaveLength(40);
    expect(validateEvent({ ...full(), version: v40 }).ok).toBe(true);
    expect(validateEvent({ ...full(), version: v40 + "a" }).ok).toBe(false);
  });
});

describe("docs wording", () => {
  it("states the CI/dev and IP behaviour precisely", () => {
    expect(DOCS).toContain("The CLI never sends in CI or test runs, and neither app sends in dev builds.");
    expect(DOCS).toContain("harness-kit's code does not store or log it");
    expect(DOCS).toContain("read in memory only to rate limit");
    expect(DOCS).toContain("not retried until the next UTC day");
    expect(DOCS).toContain("sent on the next run or launch after the notice");
    expect(DOCS).toContain("Pages Functions cannot run a scheduled job");
    expect(DOCS).not.toContain("tried again on the next run");
    expect(DOCS).not.toContain("Never in CI, in test runs, or in dev builds.");
  });
});
