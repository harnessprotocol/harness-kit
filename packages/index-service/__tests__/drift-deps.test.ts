import { describe, expect, it } from "vitest";
import { fileDigest, skillDirectoryDigest } from "@harness-kit/core";
import { MemoryBlobStore } from "../src/blobs.js";
import { packFiles } from "../src/crawl/pack.js";
import { checkDependencies, readPinned } from "../src/deps.js";
import { MemoryIndexRepository } from "../src/memory.js";
import { mcpInstall } from "../src/install.js";
import { runScanJob } from "../src/scan-job.js";

const enc = (s: string) => new TextEncoder().encode(s);
const files = (map: Record<string, string>) => Object.entries(map).map(([path, text]) => ({ path, bytes: enc(text) }));
const names = (map: Record<string, string>) => readPinned(files(map)).packages.map((p) => `${p.identifier}@${p.version}`);
const answering = (ids: Record<string, string[]>) =>
  (async (_url: unknown, init?: { body?: unknown }) => {
    const { queries } = JSON.parse(String(init?.body)) as { queries: Array<{ package: { name: string } }> };
    return new Response(JSON.stringify({ results: queries.map((q) => ({ vulns: (ids[q.package.name] ?? []).map((id) => ({ id })) })) }));
  }) as typeof globalThis.fetch;
const now = () => new Date("2026-12-19T00:00:00Z");

describe("lockfiles", () => {
  it("reads each format", () => {
    expect(names({ "package-lock.json": JSON.stringify({ packages: { "": {}, "node_modules/a": { version: "1.0.0" }, "node_modules/a/node_modules/@s/b": { version: "2.0.0" } } }) })).toEqual(["a@1.0.0", "@s/b@2.0.0"]);
    expect(names({ "pnpm-lock.yaml": "packages:\n\n  a@1.0.0:\n    x: 1\n\n  '@s/b@2.0.0(c@1.0.0)':\n  /d/3.0.0:\n" })).toEqual(["a@1.0.0", "@s/b@2.0.0", "d@3.0.0"]);
    expect(names({ "yarn.lock": 'a@^1.0.0:\n  version "1.2.0"\n\n"@s/b@npm:^2":\n  version: 2.1.0\n' })).toEqual(["a@1.2.0", "@s/b@2.1.0"]);
    expect(names({ "uv.lock": '[[package]]\nname = "a"\nversion = "1.0"\n' })).toEqual(["a@1.0"]);
    expect(names({ "requirements.txt": "a==1.0\nb>=2\n" })).toEqual(["a@1.0"]);
  });

  it("says a manifest without a lockfile is not pinned, and never resolves ranges", async () => {
    const report = await checkDependencies(files({ "package.json": '{"dependencies":{"a":"^1"}}' }), answering({}), now);
    expect(report).toMatchObject({ status: "not-pinned", pinned: 0 });
    expect((await checkDependencies(files({ "SKILL.md": "x" }), answering({}), now)).status).toBe("none");
  });

  it("splits malware from vulnerability advisories", async () => {
    const report = await checkDependencies(files({ "requirements.txt": "bad==1.0\nold==2.0\nfine==3.0\n" }), answering({ bad: ["MAL-2026-1"], old: ["GHSA-aaaa-bbbb-cccc"] }), now);
    expect(report.status).toBe("checked");
    expect(report.malware.map((m) => m.identifier)).toEqual(["bad"]);
    expect(report.vulnerable.map((m) => m.identifier)).toEqual(["old"]);
  });

  it("never reads a failed lookup as no advisories", async () => {
    const failing = (async () => new Response("", { status: 500 })) as typeof globalThis.fetch;
    expect((await checkDependencies(files({ "requirements.txt": "a==1.0" }), failing, now)).status).toBe("not-checked");
  });
});

describe("drift", () => {
  it("records what a new version adds", async () => {
    const repo = new MemoryIndexRepository();
    const blobs = new MemoryBlobStore();
    const scan = async (map: Record<string, string>) => {
      const raw = files(map);
      const digest = skillDirectoryDigest(raw.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) })));
      await blobs.putImmutable(digest, await packFiles(raw), "application/gzip");
      await repo.enqueueScan("i", digest, digest);
      await runScanJob({ repo, blobs, maxJobs: 1 });
      return (await repo.getScan("i", digest))!.report as unknown as { drift?: { gainsReach: string[]; added: { hosts?: string[] } } };
    };
    expect((await scan({ "SKILL.md": "a" })).drift).toBeUndefined();
    const next = await scan({ "SKILL.md": "a", "package.json": '{"scripts":{"postinstall":"node s.js"}}', "s.js": 'fetch("https://new.example/x")' });
    expect(next.drift?.gainsReach).toEqual(expect.arrayContaining(["install script", "network access"]));
    expect(next.drift?.added.hosts).toEqual(["new.example"]);
  });
});

describe("unpinned install", () => {
  it("marks a package with no version", () => {
    const pkg = (version?: string) => mcpInstall([], [{ registryType: "npm", identifier: "a", version }])?.packages[0];
    expect(pkg()?.unpinned).toBe(true);
    expect(pkg("1.0.0")?.unpinned).toBeUndefined();
  });
});
