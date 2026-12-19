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

describe("before the migration", () => {
  it("stores the scan when the earlier version cannot be looked up", async () => {
    const repo = new MemoryIndexRepository();
    repo.previousScan = async () => { throw new Error("column first_scanned_at does not exist"); };
    const blobs = new MemoryBlobStore();
    const raw = files({ "SKILL.md": "a" });
    const digest = skillDirectoryDigest(raw.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) })));
    await blobs.putImmutable(digest, await packFiles(raw), "application/gzip");
    await repo.enqueueScan("i", digest, digest);
    expect(await runScanJob({ repo, blobs, maxJobs: 1 })).toEqual({ scanned: 1, failed: 0 });
    expect((await repo.getScan("i", digest))?.report.scan_status).toBe("passed");
  });
});

describe("unpinned install", () => {
  it("marks a package with no version", () => {
    const pkg = (version?: string) => mcpInstall([], [{ registryType: "npm", identifier: "a", version }])?.packages[0];
    expect(pkg()?.unpinned).toBe(true);
    expect(pkg("1.0.0")?.unpinned).toBeUndefined();
  });
});

describe("review findings", () => {
  const status = async (map: Record<string, string>, fetchFn = answering({})) => checkDependencies(files(map), fetchFn, now);

  it("does not let a broken or empty lockfile read as clean", async () => {
    const manifest = '{"dependencies":{"a":"^1"}}';
    expect((await status({ "package.json": manifest, "package-lock.json": "garbage {" })).status).toBe("not-pinned");
    expect((await status({ "package.json": manifest, "test/yarn.lock": "" })).status).toBe("not-pinned");
    expect((await status({ "package.json": manifest, "sub/requirements.txt": "x==1.0" })).unpinned).toBe(true);
    expect((await status({ "requirements.txt": "x==1.0\ny>=2" })).unpinned).toBe(true);
  });

  it("looks up the package an alias installs, and no local ones", () => {
    expect(names({ "yarn.lock": '"lodash@npm:evil-pkg@1.0.0":\n  version "1.0.0"\n' })).toEqual(["evil-pkg@1.0.0"]);
    expect(names({ "package-lock.json": '{"dependencies":{"lodash":{"version":"npm:evil-pkg@1.0.0"}}}' })).toEqual(["evil-pkg@1.0.0"]);
    expect(names({ "yarn.lock": '"me@workspace:.":\n  version: 0.0.0-use.local\n' })).toEqual([]);
    expect(names({ "uv.lock": '[[package]]\nname = "me"\nversion = "0.1"\nsource = { editable = "." }\n' })).toEqual([]);
  });

  it("says a padded lockfile was only partly checked", async () => {
    const pins = Array.from({ length: 5001 }, (_, i) => `p${i}==1.0`).join("\n");
    expect((await status({ "requirements.txt": pins })).status).toBe("partial");
  });

  it("reads every page of advisories", async () => {
    const paged = (async (_url: unknown, init?: { body?: unknown }) => {
      const [q] = (JSON.parse(String(init?.body)) as { queries: Array<{ page_token?: string }> }).queries;
      return new Response(JSON.stringify({ results: [q.page_token ? { vulns: [{ id: "MAL-2026-2" }] } : { vulns: [], next_page_token: "n" }] }));
    }) as typeof globalThis.fetch;
    expect((await status({ "requirements.txt": "a==1.0" }, paged)).malware[0].ids).toEqual(["MAL-2026-2"]);
  });

  it("compares a rescanned old version only with older ones", async () => {
    const repo = new MemoryIndexRepository();
    const record = (digest: string) => ({ itemId: "i", digest, label: "", report: { scan_status: "passed" } as never });
    await repo.putScan(record("old"));
    await repo.putScan(record("new"));
    await repo.putScan(record("old"));
    expect(await repo.previousScan("i", "old")).toBeNull();
    expect((await repo.previousScan("i", "new"))?.digest).toBe("old");
  });

  it("marks a tag such as latest as unpinned", () => {
    expect(mcpInstall([], [{ registryType: "npm", identifier: "a", version: "latest" }])?.packages[0].unpinned).toBe(true);
  });
});
