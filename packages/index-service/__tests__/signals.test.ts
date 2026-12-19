import { describe, expect, it } from "vitest";
import { runAdmin } from "../src/bin/admin.js";
import { MemoryIndexRepository } from "../src/index.js";
import { computeSignal, computeSignals } from "../src/signals.js";
import type { Item, SignalInput } from "../src/types.js";

const NOW = new Date("2026-12-19T00:00:00.000Z");
const DIGEST = "a".repeat(64);
const NONE = { shell: "none-found", network: "none-found", files: "none-found", env: "none-found" };

function item(extra: Partial<Item> = {}): Item {
  return { id: "gh:acme/tool", kind: "skill", name: "tool", description: "", repo: "acme/tool", sources: ["topic"], firstSeen: NOW.toISOString(), status: "active", ...extra };
}

function input(extra: Partial<SignalInput> = {}): SignalInput {
  return { item: item(), blocked: false, repo: { checked: true, archived: false, pushedAt: NOW.toISOString() }, ...extra };
}

const scanned = (status: string, access: Record<string, string> = NONE, permissionsKnown = true) => ({ status, access, permissionsKnown });
const signal = (extra: Partial<SignalInput> = {}) => computeSignal(input(extra), NOW);

describe("exposure", () => {
  it("is none-found only when the scan ran and permissions are known", () => {
    expect(signal({ scan: scanned("passed") }).exposure).toBe("none-found");
    expect(signal({ scan: scanned("passed", NONE, false) }).exposure).toBe("unknown");
    expect(signal({ scan: scanned("not_scanned") }).exposure).toBe("unknown");
    expect(signal({ scan: { status: "passed", permissionsKnown: true } }).exposure).toBe("unknown");
    expect(signal().exposure).toBe("unknown");
    expect(signal({ scan: scanned("passed", { ...NONE, env: "unknown" }) }).exposure).toBe("unknown");
  });

  it("raises the tier to what was found even when the rest is unknown", () => {
    const access = { shell: "found", network: "unknown", files: "unknown", env: "unknown" };
    expect(signal({ scan: scanned("passed", access, false) }).exposure).toBe("runs-commands");
  });

  it("takes the highest of several capabilities", () => {
    expect(signal({ scan: scanned("passed", { ...NONE, shell: "found", network: "found" }) }).exposure).toBe("runs-commands");
    expect(signal({ scan: scanned("passed", { ...NONE, network: "found", files: "found" }) }).exposure).toBe("network");
    expect(signal({ scan: scanned("passed", { ...NONE, files: "found", env: "found" }) }).exposure).toBe("files");
  });

  it.each([
    ["network", "network"],
    ["files", "files"],
    ["env", "environment"],
  ])("never says none-found when the manifest or findings show %s", (key, tier) => {
    const declared = { network: false, files: false, env: false, [key]: true };
    expect(signal({ scan: { ...scanned("passed"), declared } }).exposure).toBe(tier);
  });

  it.each([
    ["network", "network"],
    ["files", "files"],
    ["env", "environment"],
  ])("reads a found %s capability as %s", (key, tier) => {
    expect(signal({ scan: scanned("passed", { ...NONE, [key]: "found" }) }).exposure).toBe(tier);
  });
});

describe("evidence", () => {
  it.each([
    ["failed", "flagged"],
    ["warnings", "flagged"],
    ["passed", "no-findings"],
    ["not_scanned", "not-scanned"],
  ])("reads a %s scan as %s", (status, tier) => {
    expect(signal({ scan: scanned(status) }).evidence).toBe(tier);
  });

  it("puts a block above the scan", () => {
    expect(signal({ scan: scanned("passed"), blocked: true }).evidence).toBe("blocked");
  });

  it("says why an MCP server was not scanned", () => {
    const mcp = (remotes: number, packages: number) =>
      signal({
        item: item({
          id: "mcp:io.github.acme/tool",
          kind: "mcp-server",
          install: {
            kind: "mcp",
            remotes: Array.from({ length: remotes }, () => ({ type: "sse" as const, url: "https://example.com/mcp", headers: false })),
            packages: Array.from({ length: packages }, () => ({ registryType: "npm" as const, identifier: "tool", env: [] })),
          },
        }),
      });
    expect(mcp(1, 0).reasons).toContain("evidence:remote-server");
    expect(mcp(1, 0).remote).toBe(true);
    expect(mcp(1, 1).reasons).toContain("evidence:package-not-scanned");
    expect(mcp(0, 1).remote).toBe(false);
    expect(mcp(0, 0).reasons).toContain("evidence:not-read");
  });

  it("reads what the registry lists when validation kept none of it", () => {
    const entry = item({ id: "mcp:io.github.acme/tool", kind: "mcp-server", repo: undefined });
    const read = (remotes: number, packages: number) => computeSignal({ item: entry, blocked: false, offers: { remotes, packages } }, NOW);
    expect(read(1, 0).reasons).toContain("evidence:remote-server");
    expect(read(1, 0).remote).toBe(true);
    expect(read(0, 1).reasons).toContain("evidence:unsupported-package");
    expect(read(0, 1).remote).toBe(false);
    expect(read(0, 0).reasons).toContain("evidence:no-package");
  });
});

describe("source", () => {
  it("ignores stars and takes Official from the list only", () => {
    expect(signal({ item: item({ stars: 100_000 }) }).source).toBe("not-curated");
    expect(signal({ item: item({ repo: "cursor/plugins" }) }).source).toBe("official");
  });

  it("puts archived and quiet above the lists", () => {
    const official = item({ repo: "cursor/plugins" });
    expect(signal({ item: official, repo: { checked: true, archived: true } }).source).toBe("archived-or-quiet");
    expect(signal({ item: official, repo: { checked: true, archived: false, pushedAt: "2026-01-01T00:00:00.000Z" } }).source).toBe("archived-or-quiet");
  });

  it("says a deleted repo is gone", () => {
    expect(signal({ repo: { checked: true, archived: false, gone: true } }).reasons).toContain("source:gone");
  });

  it("is not-checked for a repo the crawl has not seen", () => {
    expect(computeSignal({ item: item(), blocked: false }, NOW).source).toBe("not-checked");
  });

  it("knows a vendor by its registry namespace", () => {
    const mcp = item({ id: "mcp:com.stripe/mcp", kind: "mcp-server", repo: undefined });
    expect(computeSignal({ item: mcp, blocked: false }, NOW).source).toBe("known-publisher");
  });
});

async function seeded() {
  const repo = new MemoryIndexRepository();
  await repo.upsertItem(item());
  await repo.addVersion({ itemId: "gh:acme/tool", digest: DIGEST, installedDigest: DIGEST, files: 1, indexedAt: NOW.toISOString() });
  return repo;
}

describe("computeSignals", () => {
  it("counts without storing on a dry run", async () => {
    const repo = await seeded();
    const out = await runAdmin(["signals"], repo, () => NOW);
    expect(out).toContain("dry run: 1 items");
    expect(out).toContain('items with a "Not scanned" chip: 1');
    expect(await repo.getSignal("gh:acme/tool")).toBeNull();
  });

  it("stores with --apply and records only changes", async () => {
    const repo = await seeded();
    await runAdmin(["signals", "--apply"], repo, () => NOW);
    await computeSignals(repo, NOW, true);
    expect(await repo.signalHistory("gh:acme/tool")).toHaveLength(0);
    await repo.block({ itemId: "gh:acme/tool", reason: "malware", at: NOW.toISOString() });
    const report = await computeSignals(repo, NOW, true);
    expect(report.causes.blocked).toBe(1);
    expect((await repo.getSignal("gh:acme/tool"))?.evidence).toBe("blocked");
    expect((await repo.signalHistory("gh:acme/tool")).map((h) => [h.was.evidence, h.now.evidence])).toEqual([["not-scanned", "blocked"]]);
  });
});
