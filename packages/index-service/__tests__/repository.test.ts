import { readFileSync } from "node:fs";
import { SEARCH_WORDS_SQL } from "../src/postgres.js";
import { cleanDeep, namePatterns } from "../src/text.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryIndexRepository, PostgresIndexRepository, applyMigrations } from "../src/index.js";
import { VENDOR_NS } from "../src/crawl/curation.js";
import { topicTags } from "../src/topics.js";
import type { IndexRepository, Item, Version } from "../src/index.js";

const databaseUrl = process.env.INDEX_TEST_DATABASE_URL;

function item(name: string, stars: number, extra: Partial<Item> = {}): Item {
  return {
    id: `gh:acme/${name}`,
    kind: "skill",
    name,
    description: "",
    sources: ["topic"],
    stars,
    firstSeen: "2026-12-01T00:00:00.000Z",
    status: "active",
    ...extra,
  };
}

function version(itemId: string, digest: string): Version {
  return { itemId, digest, installedDigest: digest, files: 3, indexedAt: "2026-12-01T00:00:00.000Z" };
}

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);

interface Harness {
  name: string;
  setup(): Promise<IndexRepository>;
  /** Makes every current claim look `ms` older. */
  ageClaims(ms: number): Promise<void>;
  teardown?(): Promise<void>;
}

let memoryClock = 0;
const harnesses: Harness[] = [
  {
    name: "memory",
    setup: async () => {
      memoryClock = 1_000_000;
      return new MemoryIndexRepository({ now: () => memoryClock });
    },
    ageClaims: async (ms) => {
      memoryClock += ms;
    },
  },
];

if (databaseUrl) {
  let pg: PostgresIndexRepository;
  harnesses.push({
    name: "postgres",
    async setup() {
      pg ??= PostgresIndexRepository.fromConnectionString(databaseUrl);
      await applyMigrations(pg.pool);
      await pg.pool.query(
        "TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags, signatures, candidates, security_signal_history, mcp_offers, security_signals RESTART IDENTITY CASCADE",
      );
      await pg.pool.query("UPDATE event_counter SET n = 0");
      return pg;
    },
    async ageClaims(ms) {
      await pg.pool.query("UPDATE scan_queue SET claimed_at = claimed_at - ($1 || ' milliseconds')::interval", [String(ms)]);
    },
    async teardown() {
      await pg?.pool.end();
    },
  });
}

for (const harness of harnesses) {
  describe(`IndexRepository (${harness.name})`, () => {
    let repo: IndexRepository;
    beforeAll(async () => {
      repo = await harness.setup();
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    beforeEach(async () => {
      repo = await harness.setup();
    });

    it("tags are derived from name and description, the same in both stores", async () => {
      const samples: Array<[string, string]> = [
        ["pdf-tests", "Browser automation with Playwright"],
        ["contest", "latest attestation"],
        ["next", "Next.js app router with Tailwind"],
        ["my_test_tool", "nothing here"],
        ["ship", "Deploy to GCP with Terraform, CI/CD and Docker"],
        ["Stripe-Billing", "payments and invoices; front-end, e2e"],
        ["memo", "knowledge graph memory for agents, reads Gmail and Slack"],
      ];
      for (const [i, [name, description]] of samples.entries()) await repo.upsertItem(item(`t${i}`, 0, { name, description, tags: ["payments"] }));
      for (const [i, [name, description]] of samples.entries()) {
        expect((await repo.getItem(`gh:acme/t${i}`))!.tags, name).toEqual(topicTags(name, description));
      }
    });

    it("searchItems filters by tag and sorts by first seen or last activity", async () => {
      await repo.upsertItem(item("a", 9, { description: "jest", firstSeen: "2026-11-01T00:00:00.000Z", lastActivity: "2026-12-05T00:00:00.000Z" }));
      await repo.upsertItem(item("b", 1, { description: "pytest", firstSeen: "2026-12-02T00:00:00.000Z" }));
      await repo.upsertItem(item("c", 5, { description: "vitest", firstSeen: "2026-11-15T00:00:00.000Z", lastActivity: "2026-12-10T00:00:00.000Z" }));
      await repo.upsertItem(item("d", 99, { description: "figma" }));
      const ids = async (sort?: "popular" | "new" | "recent") =>
        (await repo.searchItems({ tag: "testing", ...(sort ? { sort } : {}), limit: 10, offset: 0 })).items.map((i) => i.name);
      expect(await ids()).toEqual(["a", "c", "b"]);
      expect(await ids("new")).toEqual(["b", "c", "a"]);
      expect(await ids("recent")).toEqual(["c", "a", "b"]);
      expect(await repo.tagCounts({})).toEqual([{ tag: "testing", count: 3 }, { tag: "design", count: 1 }]);
      expect(await repo.tagCounts({ kind: "plugin" })).toEqual([]);
    });

    it("kindCounts counts active items per kind; lastEventAt is the newest event's time", async () => {
      await repo.upsertItem(item("a", 0));
      await repo.upsertItem(item("b", 0, { kind: "plugin" }));
      await repo.upsertItem(item("c", 0, { status: "delisted" }));
      expect(await repo.kindCounts({})).toEqual({ skill: 1, plugin: 1 });
      expect(await repo.kindCounts({ idScope: "gh:acme/b" })).toEqual({ plugin: 1 });
      expect(await repo.lastEventAt()).toBeNull();
      await repo.appendEvent({ at: "2026-12-01T00:00:00.000Z", type: "new-item", itemId: "gh:acme/a" });
      await repo.appendEvent({ at: "2026-12-03T10:00:00.000Z", type: "new-item", itemId: "gh:acme/b" });
      expect(await repo.lastEventAt()).toBe("2026-12-03T10:00:00.000Z");
    });

    it("clears the etags only of repos with an active plugin skipped for size", async () => {
      const at = "2026-12-28T00:00:00.000Z";
      const skips = { big: "cap:maxFiles", skill: "cap:maxFiles", linked: "symlink: a", deep: "cap:maxDepth", gone: "cap:maxFiles" };
      for (const [name, reason] of Object.entries(skips)) {
        await repo.upsertItem(item(name, 1, { kind: name === "skill" ? "skill" : "plugin", repo: `Acme/${name}`, lastSkip: { reason, commit: "c", at }, ...(name === "gone" ? { status: "missing" as const } : {}) }));
        await repo.putCrawlState({ key: `repo:acme/${name}`, cursor: "{}", etag: "e", updatedAt: at });
      }
      expect(await repo.clearSizeSkippedEtags()).toBe(1);
      expect(await repo.getCrawlState("repo:acme/big")).toMatchObject({ cursor: "{}" });
      expect((await repo.getCrawlState("repo:acme/big"))?.etag).toBeUndefined();
      for (const name of ["skill", "linked", "deep", "gone"]) expect((await repo.getCrawlState(`repo:acme/${name}`))?.etag).toBe("e");
      expect(await repo.clearSizeSkippedEtags()).toBe(0);
    });

    it("queues repos skipped for size and not read since in turn with the others", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      const names = ["acme/Popular", "acme/Archive", "acme/Kept", "acme/Reread", "acme/Files"];
      await repo.addCandidates(names, "search", at);
      await repo.recordRefresh(
        new Map(names.map((n, i) => [n, { head: "h", stars: 100 - i * 10, pushedAt: at, archived: false, topical: true }])),
        at,
      );
      const skip = (name: string, reason: string) =>
        repo.putCrawlState({ key: `repo-skip:${name}`, cursor: JSON.stringify({ reason, commit: "h", at }), updatedAt: at });
      await skip("acme/archive", "cap:archive");
      await skip("acme/kept", "cap:repoKeptBytes");
      // Read again since the skip: the etag says so.
      await skip("acme/reread", "cap:repoKeptBytes");
      await repo.putCrawlState({ key: "repo:acme/reread", etag: "e", updatedAt: at });
      // Not a limit the reader changed: stays in star order.
      await skip("acme/files", "cap:repoFiles");
      const order = async (limit: number) => (await repo.pendingCandidates(2, limit, at, 0)).map((c) => c.name);
      expect(await order(10)).toEqual(["acme/Archive", "acme/Popular", "acme/Kept", "acme/Reread", "acme/Files"]);
      // The turns are taken before the limit, so a long queue of re-reads never holds all of it.
      expect(await order(2)).toEqual(["acme/Archive", "acme/Popular"]);
      // One failed re-read gives up the front place, so a repo that always times out cannot hold it.
      await repo.markWalked("acme/Archive", undefined, 2, at, true);
      expect(await order(10)).toEqual(["acme/Kept", "acme/Popular", "acme/Archive", "acme/Reread", "acme/Files"]);
    });

    it("stores overlapping candidates from two steps at once", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      const names = Array.from({ length: 2000 }, (_, i) => `acme/r${i}`);
      await repo.addCandidates(names, "search", at);
      const back = [...names].reverse();
      await Promise.all(Array.from({ length: 10 }, (_, i) => repo.addCandidates(i % 2 ? names : back, i % 2 ? "search" : "mcp", at)));
      expect(await repo.getCandidate("acme/r0")).toMatchObject({ source: "search" });
    });

    it("queues repos with an active plugin skipped for size first, until they are read again", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      const names = ["Acme/Popular", "Acme/Plugin", "Acme/Skill", "Acme/Linked", "Acme/Gone"];
      await repo.addCandidates(names, "search", at);
      await repo.recordRefresh(
        new Map(names.map((n, i) => [n, { head: "h", stars: 100 - i * 10, pushedAt: at, archived: false, topical: true }])),
        at,
      );
      const skipped = (name: string, reason: string, over = {}) =>
        repo.upsertItem(item(name, 1, { kind: "plugin", repo: `Acme/${name}`, lastSkip: { reason, commit: "c", at }, ...over }));
      await skipped("Plugin", "cap:maxFileBytes");
      await skipped("Skill", "cap:maxFiles", { kind: "skill" });
      await skipped("Linked", "symlink: a");
      await skipped("Gone", "cap:maxFiles", { status: "missing" });
      const order = async () => (await repo.pendingCandidates(2, 10, at, 0)).map((c) => c.name);
      expect(await order()).toEqual(["Acme/Plugin", "Acme/Popular", "Acme/Skill", "Acme/Linked", "Acme/Gone"]);
      // Still over the limit after a read: the etag says it was read.
      await repo.putCrawlState({ key: "repo:acme/plugin", etag: "e", updatedAt: at });
      expect(await order()).toEqual(["Acme/Popular", "Acme/Plugin", "Acme/Skill", "Acme/Linked", "Acme/Gone"]);
    });

    it("install facts round-trip through upsertItem", async () => {
      const install = { kind: "plugin" as const, marketplaceRepo: "acme/m", marketplaceName: "mk", plugin: "p" };
      await repo.upsertItem(item("p", 0, { install }));
      expect((await repo.getItem("gh:acme/p"))!.install).toEqual(install);
      await repo.upsertItem(item("p", 0));
      expect((await repo.getItem("gh:acme/p"))!.install).toBeUndefined();
    });

    it("addVersion is idempotent per digest", async () => {
      await repo.upsertItem(item("pdf", 1));
      expect(await repo.addVersion(version("gh:acme/pdf", DIGEST_A))).toBe(true);
      expect(await repo.addVersion(version("gh:acme/pdf", DIGEST_A))).toBe(false);
      expect((await repo.latestVersion("gh:acme/pdf"))?.digest).toBe(DIGEST_A);
    });

    it("getVersion and listVersions read versions, newest insertion first", async () => {
      await repo.upsertItem(item("pdf", 1));
      await repo.addVersion(version("gh:acme/pdf", DIGEST_A));
      await repo.addVersion({ ...version("gh:acme/pdf", DIGEST_B), commit: "c".repeat(40) });
      expect((await repo.getVersion("gh:acme/pdf", DIGEST_B))?.commit).toBe("c".repeat(40));
      expect(await repo.getVersion("gh:acme/pdf", "f".repeat(64))).toBeNull();
      expect(await repo.getVersion("gh:acme/other", DIGEST_A)).toBeNull();
      expect((await repo.listVersions("gh:acme/pdf", 10)).map((v) => v.digest)).toEqual([DIGEST_B, DIGEST_A]);
      expect((await repo.listVersions("gh:acme/pdf", 1)).map((v) => v.digest)).toEqual([DIGEST_B]);
    });

    it("currentDigest follows the newest new-item or new-version event, not the latest insertion", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      await repo.upsertItem(item("pdf", 1));
      expect(await repo.currentDigest("gh:acme/pdf")).toBeNull();
      await repo.addVersion(version("gh:acme/pdf", DIGEST_A));
      // No event yet: the most recent version by insertion.
      expect(await repo.currentDigest("gh:acme/pdf")).toBe(DIGEST_A);
      await repo.addVersion(version("gh:acme/pdf", DIGEST_B));
      expect(await repo.currentDigest("gh:acme/pdf")).toBe(DIGEST_B);
      await repo.appendEvent({ at, type: "new-version", itemId: "gh:acme/pdf", digest: DIGEST_A });
      await repo.appendEvent({ at, type: "new-version", itemId: "gh:acme/pdf", digest: DIGEST_B });
      // Revert to A: addVersion is a no-op, the event is the record.
      expect(await repo.addVersion(version("gh:acme/pdf", DIGEST_A))).toBe(false);
      await repo.appendEvent({ at, type: "new-version", itemId: "gh:acme/pdf", digest: DIGEST_A });
      await repo.appendEvent({ at, type: "missing", itemId: "gh:acme/pdf" });
      await repo.appendEvent({ at, type: "new-version", itemId: "gh:acme/other", digest: DIGEST_B });
      expect((await repo.latestVersion("gh:acme/pdf"))?.digest).toBe(DIGEST_B);
      expect(await repo.currentDigest("gh:acme/pdf")).toBe(DIGEST_A);
      // A repo re-registered under the name starts over with new-item: the old new-version events stop counting.
      await repo.appendEvent({ at, type: "new-item", itemId: "gh:acme/pdf", digest: DIGEST_B });
      expect(await repo.currentDigest("gh:acme/pdf")).toBe(DIGEST_B);
      expect((await repo.currentScanSummaries(["gh:acme/pdf"])).map((s) => s.digest)).not.toContain(DIGEST_A);
    });

    it("currentScanSummaries returns the scan of each current version, skipping unscanned items", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      const report = (scan_status: string) => ({ scan_status, findings: [{ id: "big" }] }) as never;
      await repo.upsertItem(item("pdf", 1));
      await repo.upsertItem(item("xls", 1));
      await repo.upsertItem(item("doc", 1));
      await repo.addVersion(version("gh:acme/pdf", DIGEST_A));
      await repo.addVersion(version("gh:acme/pdf", DIGEST_B));
      await repo.addVersion(version("gh:acme/xls", DIGEST_A));
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report: report("passed"), label: "No findings" });
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_B, report: report("failed"), label: "Critical" });
      await repo.appendEvent({ at, type: "new-version", itemId: "gh:acme/pdf", digest: DIGEST_A });
      const all = ["gh:acme/pdf", "gh:acme/xls", "gh:acme/doc", "gh:acme/missing"];
      expect(await repo.currentScanSummaries(all)).toEqual([
        { itemId: "gh:acme/pdf", digest: DIGEST_A, label: "No findings", status: "passed" },
      ]);
      expect(await repo.currentScanSummaries([])).toEqual([]);
    });

    it("searchItems idScope matches the id itself and paths below it, not a longer sibling name", async () => {
      await repo.upsertItem({ ...item("kit", 1), id: "gh:acme/kit" });
      await repo.upsertItem({ ...item("sub", 1), id: "gh:acme/kit/skills/a" });
      await repo.upsertItem({ ...item("foo", 1), id: "gh:acme/kit-foo/x" });
      await repo.upsertItem({ ...item("pct", 1), id: "gh:acme/kit_/x" });
      const res = await repo.searchItems({ idScope: "gh:acme/kit", limit: 10, offset: 0 });
      expect(res.items.map((i) => i.id).sort()).toEqual(["gh:acme/kit", "gh:acme/kit/skills/a"]);
      expect(res.total).toBe(2);
    });

    it("events are gap-free", async () => {
      const seqs: number[] = [];
      for (const type of ["new-item", "new-version", "missing"] as const) {
        seqs.push((await repo.appendEvent({ at: "2026-12-01T00:00:00.000Z", type, itemId: "gh:acme/pdf" })).seq);
      }
      expect(seqs).toEqual([1, 2, 3]);
      expect((await repo.eventsSince(1, 10)).map((e) => e.seq)).toEqual([2, 3]);
    });

    it("a failed append burns no seq", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      expect((await repo.appendEvent({ at, type: "new-item", itemId: "gh:acme/pdf" })).seq).toBe(1);
      await expect(repo.appendEvent({ at, type: "bogus" as never, itemId: "gh:acme/pdf" })).rejects.toThrow();
      expect((await repo.appendEvent({ at, type: "missing", itemId: "gh:acme/pdf" })).seq).toBe(2);
      expect((await repo.eventsSince(0, 10)).map((e) => e.seq)).toEqual([1, 2]);
    });

    it("name match with 10 stars beats description-only match with 20 stars", async () => {
      await repo.upsertItem(item("reader", 20, { description: "extracts pdf text" }));
      await repo.upsertItem(item("pdf-tool", 10));
      const { items } = await repo.searchItems({ q: "pdf", limit: 10, offset: 0 });
      expect(items.map((i) => i.name)).toEqual(["pdf-tool", "reader"]);
    });

    it("recent activity adds a boost, and ties break by id in code-unit order", async () => {
      const recent = new Date().toISOString();
      await repo.upsertItem(item("a-pdf", 5, { lastActivity: "2020-01-01T00:00:00.000Z" }));
      await repo.upsertItem(item("b-pdf", 5, { lastActivity: recent }));
      expect((await repo.searchItems({ q: "pdf", limit: 10, offset: 0 })).items.map((i) => i.name)).toEqual([
        "b-pdf",
        "a-pdf",
      ]);
      await repo.upsertItem(item("a-pdf", 5));
      await repo.upsertItem(item("b-pdf", 5));
      await repo.upsertItem(item("Z-pdf", 5));
      // "gh:acme/Z-pdf" sorts before "gh:acme/a-pdf" in code-unit order.
      expect((await repo.searchItems({ q: "pdf", limit: 10, offset: 0 })).items.map((i) => i.name)).toEqual([
        "Z-pdf",
        "a-pdf",
        "b-pdf",
      ]);
    });

    it("lists identical installed files once and reports the copies", async () => {
      const add = async (name: string, stars: number, installed: string, extra: Partial<Item> = {}) => {
        await repo.upsertItem(item(name, stars, extra));
        await repo.addVersion({ ...version(`gh:acme/${name}`, installed), installedDigest: installed });
      };
      await add("copy-small", 1, "7".repeat(64));
      await add("copy-big", 50, "7".repeat(64));
      await add("copy-plugin", 3, "7".repeat(64), { kind: "plugin" });
      await add("other", 2, "8".repeat(64));
      await repo.upsertItem(item("bare", 0, { kind: "mcp-server" }));

      // Nothing collapses until copies are marked.
      expect((await repo.searchItems({ limit: 10, offset: 0 })).total).toBe(5);
      expect(await repo.markCopies()).toBe(2);
      expect(await repo.markCopies()).toBe(0);
      expect((await repo.getItem("gh:acme/copy-small"))?.copyOf).toBe("gh:acme/copy-big");
      // A scoped (first-party only) list keeps every copy.
      expect((await repo.searchItems({ idScope: "gh:acme/copy-small", limit: 10, offset: 0 })).total).toBe(1);

      const found = await repo.searchItems({ limit: 10, offset: 0 });
      expect(found.total).toBe(4);
      expect(found.items.map((i) => [i.id, i.copies])).toEqual([
        ["gh:acme/copy-big", 2],
        ["gh:acme/copy-plugin", undefined],
        ["gh:acme/other", undefined],
        ["gh:acme/bare", undefined],
      ]);
      expect((await repo.searchItems({ limit: 10, offset: 20 })).total).toBe(4);
      expect(await repo.kindCounts({})).toEqual({ skill: 2, plugin: 1, "mcp-server": 1 });
      expect((await repo.copiesOf("gh:acme/copy-small")).map((i) => i.id)).toEqual(["gh:acme/copy-big", "gh:acme/copy-small"]);
      expect(await repo.copiesOf("gh:acme/bare")).toEqual([]);

      // A newer version with other content leaves the group.
      await repo.addVersion({ ...version("gh:acme/copy-small", "9".repeat(64)), installedDigest: "9".repeat(64) });
      expect(await repo.markCopies()).toBe(2);
      expect((await repo.searchItems({ limit: 10, offset: 0 })).total).toBe(5);
      expect((await repo.copiesOf("gh:acme/copy-big")).map((i) => i.id)).toEqual(["gh:acme/copy-big"]);
    });

    it("stores a report whose text was cut inside a surrogate pair", async () => {
      const report = cleanDeep({ scan_status: "passed", snippet: "cut \ud83d", ok: "\ud83d\ude00" }) as never;
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report, label: "clean" });
      expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.report).toMatchObject({ snippet: "cut \ufffd", ok: "\ud83d\ude00" });
    });

    it("ranks a repo's own item above a child sharing more stars", async () => {
      await repo.upsertItem(item("child", 100, { path: "skills/child" }));
      await repo.upsertItem(item("root", 20));
      expect((await repo.searchItems({ limit: 10, offset: 0 })).items.map((i) => i.name)).toEqual(["root", "child"]);
    });

    const found = async (q: string, extra = {}) => (await repo.searchItems({ q, limit: 20, offset: 0, ...extra })).items.map((i) => i.name);
    const mcp = (name: string, extra: Partial<Item> = {}): Item => {
      const { stars: _stars, ...rest } = item(name, 0, { id: `mcp:${name}`, kind: "mcp-server", description: "github playwright stripe", ...extra });
      return rest;
    };

    it("ranks a name the same however its words are joined, then phrase, repo and scattered words", async () => {
      await repo.upsertItem(item("described", 100_000, { description: "does code review" }));
      await repo.upsertItem(item("review-my-code", 9_000, { description: "code review" }));
      await repo.upsertItem(item("by-repo", 50, { description: "code review", repo: "acme/code-review" }));
      await repo.upsertItem(item("github-code-review", 20, { description: "code review" }));
      await repo.upsertItem(item("code-review", 1));
      const order = ["code-review", "github-code-review", "by-repo", "review-my-code", "described"];
      expect(await found("code review")).toEqual(order);
      expect(await found("Code  Review")).toEqual(order);
      expect((await found("code-review"))[0]).toBe("code-review");
    });

    it("reads an MCP server's name without the labels every publisher shares", async () => {
      await repo.upsertItem(mcp("io.github.acme/other"));
      await repo.upsertItem(mcp("io.github.acme/github-tools"));
      await repo.upsertItem(mcp("io.github.acme/playwright-mcp"));
      await repo.upsertItem(mcp("io.github.acme/stripe"));
      await repo.upsertItem(mcp("com.stripe/mcp"));
      // The shared io.github prefix is not a match for "github".
      expect((await found("github"))[0]).toBe("io.github.acme/github-tools");
      expect((await found("playwright"))[0]).toBe("io.github.acme/playwright-mcp");
      // A whole registry name, as pasted from the registry.
      await repo.upsertItem(item("mentions", 90_000, { description: "wraps io.github.acme/stripe and com.stripe/mcp" }));
      expect((await found("io.github.acme/stripe"))[0]).toBe("io.github.acme/stripe");
      expect((await found("com.stripe/mcp"))[0]).toBe("com.stripe/mcp");
      // Both are named stripe; the vendor's own server comes first.
      expect((await found("stripe")).slice(0, 2)).toEqual(["com.stripe/mcp", "io.github.acme/stripe"]);
    });

    it("orders MCP servers by their repo's stars, taken from the last check", async () => {
      const at = "2026-12-20T00:00:00.000Z";
      await repo.upsertItem(mcp("io.github.a/none"));
      await repo.upsertItem(mcp("io.github.b/few", { repo: "B/few" }));
      await repo.upsertItem(mcp("io.github.c/many", { repo: "c/many" }));
      await repo.upsertItem(mcp("com.notion/mcp"));
      await repo.addCandidates(["b/few", "c/many"], "mcp", at);
      // Not checked yet: nothing to copy.
      expect(await repo.copyRepoFacts()).toBe(0);
      const head = { head: "h", pushedAt: "2020-01-01T00:00:00.000Z", archived: false };
      await repo.recordRefresh(new Map([["b/few", { ...head, stars: 5 }], ["c/many", { ...head, stars: 900 }]]) as never, at);
      expect(await repo.copyRepoFacts()).toBe(2);
      expect(await repo.copyRepoFacts()).toBe(0);
      expect(await repo.getItem("mcp:io.github.b/few")).toMatchObject({ stars: 5, lastActivity: head.pushedAt });
      const { items } = await repo.searchItems({ kind: "mcp-server", limit: 10, offset: 0 });
      expect(items.map((i) => i.name)).toEqual(["com.notion/mcp", "io.github.c/many", "io.github.b/few", "io.github.a/none"]);
    });

    it("finds items by their repo and MCP servers by the words in their name", async () => {
      await repo.upsertItem(item("research", 15, { repo: "harnessprotocol/harness-kit", description: "next.js and C++ notes" }));
      await repo.upsertItem(item("other", 900, { description: "a harness for kits" }));
      await repo.upsertItem(mcp("io.github.acme/pdf-reader", { description: "Reads files" }));
      expect(await found("harness-kit")).toEqual(["research"]);
      expect(await found("harnessprotocol/harness-kit")).toEqual(["research"]);
      expect(await found("harnessprotocol research")).toEqual(["research"]);
      expect(await found("next.js")).toEqual(["research"]);
      expect(await found("pdf")).toEqual(["io.github.acme/pdf-reader"]);
      // The prefix every GitHub publisher shares finds nothing.
      expect(await found("github")).toEqual([]);
      expect(await found("io.github.acme/pdf-reader")).toEqual(["io.github.acme/pdf-reader"]);
      expect(await found("https://github.com/harnessprotocol/harness-kit")).toEqual(["research"]);
      for (const end of [".git", "/", "/tree/main/plugins/research", "?tab=readme", "#readme"]) {
        expect(await found(`https://github.com/harnessprotocol/harness-kit${end}`), end).toEqual(["research"]);
      }
      await repo.upsertItem(mcp("com.stripe/mcp", { description: "Payments, see docs.stripe.com" }));
      for (const q of ["com.stripe", "com.stripe/", "com.stripe/mcp payments", "https://docs.stripe.com"]) expect(await found(q), q).toEqual(["com.stripe/mcp"]);
      // An address or a dotted name asks for all its words: only a registry name loses its first label.
      await repo.upsertItem(item("notes", 2, { description: "com docs to read" }));
      expect(await found("https://stripe.com/docs")).toEqual(["com.stripe/mcp"]);
      expect(await found("dev.to")).toEqual([]);
      expect((await found("com.docs")).sort()).toEqual(["com.stripe/mcp", "notes"]);
      for (const q of ["io.github.acme", "io.github.acme/", "io.github.acme files"]) expect(await found(q), q).toEqual(["io.github.acme/pdf-reader"]);
    });

    it("accepts a query with no words in it", async () => {
      await repo.upsertItem(item("pdf", 1));
      for (const sort of ["popular", "new", "recent"] as const) expect(await found("pdf", { sort })).toEqual(["pdf"]);
      expect(namePatterns("pdf ".repeat(50))!.each).toHaveLength(1);
      expect(namePatterns("a b c d e f g h i j k l")!.each).toHaveLength(8);
      expect(namePatterns("MCP server")).toBeNull();
      expect(await found("++")).toEqual([]);
    });

    it("search ranks exact name first, then stars", async () => {
      await repo.upsertItem(item("forms-pdf-tool", 50));
      await repo.upsertItem(item("pdf-forms", 500));
      await repo.upsertItem(item("pdf", 10));
      const { items, total } = await repo.searchItems({ q: "pdf", limit: 10, offset: 0 });
      expect(items.map((i) => i.name)).toEqual(["pdf", "pdf-forms", "forms-pdf-tool"]);
      expect(total).toBe(3);
    });

    it("delisted and missing items are excluded from search", async () => {
      await repo.upsertItem(item("pdf", 10));
      await repo.upsertItem(item("pdf-old", 10, { status: "delisted", delistReason: "removed" }));
      await repo.upsertItem(item("pdf-gone", 10, { status: "missing" }));
      const { items, total } = await repo.searchItems({ q: "pdf", limit: 10, offset: 0 });
      expect(items.map((i) => i.name)).toEqual(["pdf"]);
      expect(total).toBe(1);
    });

    it("claimScan hands each job out once", async () => {
      await repo.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/pdf");
      const [a, b] = await Promise.all([repo.claimScan(), repo.claimScan()]);
      expect([a, b].filter((j) => j !== null)).toHaveLength(1);
      expect(await repo.claimScan()).toBeNull();
    });

    it("claimScan reclaims a claim older than the stale window, not a fresh one", async () => {
      await repo.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/pdf");
      expect((await repo.claimScan())?.digest).toBe(DIGEST_A);
      await harness.ageClaims(899_000);
      expect(await repo.claimScan()).toBeNull();
      await harness.ageClaims(2_000);
      expect((await repo.claimScan())?.digest).toBe(DIGEST_A);
      expect(await repo.claimScan()).toBeNull();
    });

    it("completeScan removes the job so it is never claimed again", async () => {
      await repo.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/pdf");
      await repo.enqueueScan("gh:acme/pdf", "b".repeat(64), "archives/pdf2");
      const job = await repo.claimScan();
      await repo.completeScan(job!.itemId, job!.digest);
      await harness.ageClaims(2_000_000);
      expect((await repo.claimScan())?.digest).toBe("b".repeat(64));
      expect(await repo.claimScan()).toBeNull();
      await repo.completeScan("gh:acme/pdf", "c".repeat(64));
    });

    it("claimScan counts attempts, and completeScan after another claimant's stale reclaim removes the job", async () => {
      await repo.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/pdf");
      expect((await repo.claimScan())?.attempts).toBe(1);
      await harness.ageClaims(900_001);
      const second = await repo.claimScan();
      expect(second?.attempts).toBe(2);
      // Documented outcome: the first claimant finishing late still deletes the job (its scan
      // is first-write-wins), so the second claimant's work is not repeated.
      await repo.completeScan("gh:acme/pdf", DIGEST_A);
      await harness.ageClaims(2_000_000);
      expect(await repo.claimScan()).toBeNull();
    });

    it("round-trips items, including excerpt, and keeps firstSeen on update", async () => {
      await repo.upsertItem(
        item("pdf", 10, {
          excerpt: "Reads PDFs",
          repo: "acme/pdf",
          license: "MIT",
          path: "skills/pdf",
          sources: ["topic", "list"],
          lastSkip: { reason: "cap:maxFiles", commit: "c1", at: "2026-12-01T00:00:00.000Z" },
        }),
      );
      const first = await repo.getItem("gh:acme/pdf");
      expect(first).toMatchObject({
        excerpt: "Reads PDFs",
        repo: "acme/pdf",
        license: "MIT",
        path: "skills/pdf",
        sources: ["topic", "list"],
        stars: 10,
        lastSkip: { reason: "cap:maxFiles", commit: "c1", at: "2026-12-01T00:00:00.000Z" },
      });
      await repo.upsertItem(item("pdf", 12, { firstSeen: "2026-12-05T00:00:00.000Z" }));
      const got = await repo.getItem("gh:acme/pdf");
      expect(got?.firstSeen).toBe("2026-12-01T00:00:00.000Z");
      expect(got?.stars).toBe(12);
      expect(got?.excerpt).toBeUndefined();
      expect(got?.lastSkip).toBeUndefined();
    });

    it("stores flags, crawl state, blocklist entries and scans", async () => {
      expect(await repo.getFlags()).toEqual({ crawlPaused: false, firstPartyOnly: false });
      await repo.setFlag("crawlPaused", true);
      expect(await repo.getFlags()).toEqual({ crawlPaused: true, firstPartyOnly: false });

      await repo.putCrawlState({ key: "topic", etag: "e1", updatedAt: "2026-12-01T00:00:00.000Z" });
      expect((await repo.getCrawlState("topic"))?.etag).toBe("e1");
      expect(await repo.getCrawlState("none")).toBeNull();

      await repo.block({ itemId: "gh:acme/pdf", reason: "bad", at: "2026-12-01T00:00:00.000Z" });
      await repo.block({ itemId: "gh:acme/pdf", reason: "worse", at: "2026-12-02T00:00:00.000Z" });
      await repo.block({ itemId: "gh:acme/pdf", digest: DIGEST_A, reason: "one version", at: "2026-12-02T00:00:00.000Z" });
      expect(await repo.blocklist()).toHaveLength(2);

      const report = { plugin_name: "pdf", scanned_files: 1, total_files: 1, permissions_known: false } as never;
      await repo.upsertItem(item("pdf", 1));
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report, label: "clean" });
      await repo.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/a");
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report, label: "rescored" });
      expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.label).toBe("rescored");
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report: { scan_status: "not_scanned" } as never, label: "Not scanned" });
      expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.label).toBe("rescored");
      expect(await repo.getScan("gh:acme/pdf", "b".repeat(64))).toBeNull();
    });

    it("unblock removes only the matching entry and reports whether one existed", async () => {
      const at = "2026-12-01T00:00:00.000Z";
      await repo.block({ itemId: "gh:acme/pdf", reason: "all", at });
      await repo.block({ itemId: "gh:acme/pdf", digest: DIGEST_A, reason: "one", at });
      expect(await repo.unblock("gh:acme/pdf", DIGEST_B)).toBe(false);
      expect(await repo.unblock("gh:acme/pdf", DIGEST_A)).toBe(true);
      expect((await repo.blocklist()).map((b) => b.digest)).toEqual([undefined]);
      expect(await repo.unblock("gh:acme/pdf")).toBe(true);
      expect(await repo.unblock("gh:acme/pdf")).toBe(false);
      expect(await repo.blocklist()).toEqual([]);
    });

    it("accepts the unblocked event type and counts items by status", async () => {
      const event = await repo.appendEvent({ at: "2026-12-01T00:00:00.000Z", type: "unblocked", itemId: "gh:acme/pdf", reason: "r" });
      expect(event.type).toBe("unblocked");
      expect(await repo.countItemsByStatus()).toEqual({ active: 0, missing: 0, delisted: 0 });
      await repo.upsertItem(item("a", 1));
      await repo.upsertItem(item("b", 1, { status: "delisted" }));
      await repo.upsertItem(item("c", 1, { status: "delisted" }));
      expect(await repo.countItemsByStatus()).toEqual({ active: 1, missing: 0, delisted: 2 });
    });

    describe("security signals", () => {
      it("reads an item's current scan, block and repo, and stores the signal", async () => {
        const at = "2026-12-19T00:00:00.000Z";
        await repo.upsertItem(item("sig", 5, { repo: "Acme/Sig" }));
        await repo.addVersion(version("gh:acme/sig", DIGEST_A));
        await repo.addCandidates(["acme/sig"], "search", at);
        await repo.recordRefresh(new Map([["acme/sig", { head: "c1", stars: 5, pushedAt: at, archived: true }]]), at);
        const permissions = { network_access: false, file_writes: false, env_var_reads: ["TOKEN"], external_urls: ["https://example.com"], filesystem_patterns: [] };
        const report = { scan_status: "passed", permissions_known: true, permissions, facts: { access: { shell: "found" } } };
        await repo.putMcpOffers("gh:acme/sig", { remotes: 2, packages: 0 });
        await repo.putMcpOffers("gh:acme/sig", { remotes: 1, packages: 3 });
        await repo.enqueueScan("gh:acme/sig", DIGEST_A, "archives/a.tgz");
        await repo.putScan({ itemId: "gh:acme/sig", digest: DIGEST_A, report: report as never, label: "x" });

        const [input] = await repo.signalInputsAfter("", 10);
        expect(input).toMatchObject({
          digest: DIGEST_A,
          scan: { status: "passed", permissionsKnown: true, access: { shell: "found" }, declared: { network: true, files: false, env: true } },
          offers: { remotes: 1, packages: 3 },
          blocked: false,
          repo: { checked: true, archived: true, pushedAt: at },
        });
        await repo.block({ itemId: "gh:acme/sig", digest: DIGEST_A, reason: "r", at });
        expect((await repo.signalInputsAfter("", 10))[0]?.blocked).toBe(true);
        expect(await repo.signalInputsAfter("gh:acme/sig", 10)).toEqual([]);

        const signal = {
          itemId: "gh:acme/sig",
          digest: DIGEST_A,
          exposure: "runs-commands" as const,
          evidence: "no-findings" as const,
          source: "archived-or-quiet" as const,
          remote: false,
          reasons: ["exposure:shell-found"],
          computedAt: at,
        };
        await repo.putSignals([signal]);
        await repo.putSignals([{ ...signal, evidence: "blocked" }]);
        expect(await repo.getSignal("gh:acme/sig")).toEqual({ ...signal, evidence: "blocked" });
        await repo.putSignals([{ ...signal, evidence: "blocked" }]);
        expect((await repo.signalHistory("gh:acme/sig")).map((c) => [c.was.evidence, c.now.evidence])).toEqual([["no-findings", "blocked"]]);
      });
    });

    describe("signatures", () => {
      const sig = (subject: string, keyId: string, signature = "c2ln") => ({
        kind: "version" as const,
        subject,
        keyId,
        payload: { itemId: "gh:acme/pdf", n: 1 },
        signature,
        signedAt: "2026-12-07T00:00:00.000Z",
      });

      it("batches current kit records across reverts, key changes and blocks", async () => {
        const id = "gh:acme/pdf";
        const at = "2026-12-01T00:00:00.000Z";
        await repo.upsertItem(item("pdf", 1));
        await repo.addVersion(version(id, DIGEST_A));
        await repo.addVersion(version(id, DIGEST_B));
        const stored = sig(id + "|" + DIGEST_A, "current");
        await repo.putSignature(stored);
        const lookup = async (key = "current") => (await repo.kitVersions([id], key)).get(id);
        expect(await lookup()).toEqual({ blocked: false, record: null });
        await repo.appendEvent({ at, type: "new-version", itemId: id, digest: DIGEST_A });
        expect(await lookup()).toEqual({ blocked: false, record: stored.payload });
        expect(await lookup("old")).toEqual({ blocked: false, record: null });
        await repo.block({ itemId: id, digest: DIGEST_A, at, reason: "test" });
        expect(await lookup()).toEqual({ blocked: true, record: null });
        expect(await repo.kitVersions([], "current")).toEqual(new Map());
      });

      it("putSignature upserts per (kind, subject, key id) and getSignature reads it back", async () => {
        expect(await repo.getSignature("version", "gh:acme/pdf|x", "k1")).toBeNull();
        await repo.upsertItem(item("pdf", 1));
        await repo.putSignature(sig("gh:acme/pdf|x", "k1"));
        await repo.putSignature(sig("gh:acme/pdf|x", "k2", "b3RoZXI="));
        expect((await repo.getSignature("version", "gh:acme/pdf|x", "k1"))?.signature).toBe("c2ln");
        expect((await repo.getSignature("version", "gh:acme/pdf|x", "k2"))?.signature).toBe("b3RoZXI=");
        await repo.putSignature({ ...sig("gh:acme/pdf|x", "k1", "bmV3"), signedAt: "2026-12-08T00:00:00.000Z" });
        const again = await repo.getSignature("version", "gh:acme/pdf|x", "k1");
        expect(again?.signature).toBe("bmV3");
        expect(again?.signedAt).toBe("2026-12-08T00:00:00.000Z");
        expect(again?.payload).toEqual({ itemId: "gh:acme/pdf", n: 1 });
        expect(await repo.getSignature("blocklist", "gh:acme/pdf|x", "k1")).toBeNull();
      });

      it("putSignature refuses a version of a delisted or unknown item, but not the blocklist", async () => {
        await repo.upsertItem(item("live", 1));
        await repo.upsertItem(item("dead", 1, { status: "delisted" }));
        expect(await repo.putSignature(sig(`gh:acme/live|${"1".repeat(64)}`, "k1"))).toBe(true);
        expect(await repo.putSignature(sig(`gh:acme/dead|${"1".repeat(64)}`, "k1"))).toBe(false);
        expect(await repo.putSignature(sig(`gh:acme/none|${"1".repeat(64)}`, "k1"))).toBe(false);
        expect(await repo.getSignature("version", `gh:acme/dead|${"1".repeat(64)}`, "k1")).toBeNull();
        expect(await repo.putSignature({ ...sig("blocklist", "k1"), kind: "blocklist" })).toBe(true);
      });

      it("lists each MCP server on its own, though two name the same package", async () => {
        const install = { kind: "mcp" as const, remotes: [], packages: [{ registryType: "npm" as const, identifier: "one", version: "1.0.0", env: [] }] };
        for (const [name, stars] of [["io.github.a/one", 5], ["io.github.b/one", 9]] as const) {
          await repo.upsertItem(item(name, stars, { id: `mcp:${name}`, kind: "mcp-server", install }));
        }
        expect((await repo.mcpPackagesToRead(10, "2026")).map((i) => i.id)).toEqual(["mcp:io.github.b/one", "mcp:io.github.a/one"]);
        for (const id of ["mcp:io.github.a/one", "mcp:io.github.b/one"]) await repo.addVersion(version(id, DIGEST_A));
        expect(await repo.mcpPackagesToRead(10, "2026")).toEqual([]);
        await repo.markCopies();
        expect((await repo.searchItems({ limit: 10, offset: 0 })).total).toBe(2);
      });

      it("listUnsignedVersions returns scanned versions of non-delisted items lacking a signature for the key", async () => {
        const scanned = async (name: string, digest: string, label: string, status: Item["status"] = "active") => {
          await repo.upsertItem(item(name, 1, { status, license: "MIT", repo: `acme/${name}`, path: `skills/${name}` }));
          await repo.addVersion({ ...version(`gh:acme/${name}`, digest), commit: "c".repeat(40) });
          await repo.putScan({ itemId: `gh:acme/${name}`, digest, report: { scan_status: "warnings", critical_count: 3, warning_count: 2, scanned_files: 5, total_files: 6 } as never, label });
        };
        await scanned("one", "1".repeat(64), "Clean");
        await scanned("two", "2".repeat(64), "Not scanned");
        await scanned("gone", "3".repeat(64), "Clean", "delisted");
        await repo.upsertItem(item("unscanned", 1));
        await repo.addVersion(version("gh:acme/unscanned", "4".repeat(64)));

        const all = (await repo.listUnsignedVersions("k1")).versions;
        expect(all.map((s) => s.version.digest).sort()).toEqual(["1".repeat(64), "2".repeat(64)]);
        const one = all.find((s) => s.item.id === "gh:acme/one")!;
        expect(one).toMatchObject({ scanLabel: "Clean", scanStatus: "warnings", criticalCount: 3, warningCount: 2, scannedFiles: 5, totalFiles: 6, item: { license: "MIT", repo: "acme/one", path: "skills/one" }, version: { commit: "c".repeat(40) } });

        const payload = { scanLabel: "Clean", scanStatus: "warnings", criticalCount: 3, warningCount: 2, scannedFiles: 5, totalFiles: 6 };
        await repo.putSignature({ ...sig(`gh:acme/one|${"1".repeat(64)}`, "k1"), payload });
        expect((await repo.listUnsignedVersions("k1")).versions.map((s) => s.item.id)).toEqual(["gh:acme/two"]);
        expect((await repo.listUnsignedVersions("k2")).versions.length).toBe(2);

        // A rescan with other results makes the stored signature stale.
        await repo.enqueueScan("gh:acme/one", "1".repeat(64), "archives/one");
        await repo.putScan({ itemId: "gh:acme/one", digest: "1".repeat(64), report: { scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 5, total_files: 6 } as never, label: "No findings" });
        expect((await repo.listUnsignedVersions("k1")).versions.map((s) => s.item.id).sort()).toEqual(["gh:acme/one", "gh:acme/two"]);
      });

      it("listUnsignedVersions pages by n: each window holds the next versions past after, across items in insertion order", async () => {
        const report = { scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 1, total_files: 1 } as never;
        const add = async (name: string, digest: string, scanned = true) => {
          await repo.addVersion(version(`gh:acme/${name}`, digest));
          if (scanned) await repo.putScan({ itemId: `gh:acme/${name}`, digest, report, label: "Clean" });
        };
        for (const name of ["p", "q", "r"]) await repo.upsertItem(item(name, 1));
        // Interleaved across items: n order is p1, q2, p3, r4, q5, r6 (r6 has no scan).
        await add("p", "1".repeat(64));
        await add("q", "2".repeat(64));
        await add("p", "3".repeat(64));
        await add("r", "4".repeat(64));
        await add("q", "5".repeat(64));
        await add("r", "6".repeat(64), false);
        const digits = (p: { versions: Array<{ version: Version }> }) => p.versions.map((s) => s.version.digest[0]);
        const all = await repo.listUnsignedVersions("k1");
        expect(digits(all)).toEqual(["1", "2", "3", "4", "5"]);

        // Sign q2: a window counts the versions it examined, signed or not.
        const payload = { scanLabel: "Clean", scanStatus: "no-findings", criticalCount: 0, warningCount: 0, scannedFiles: 1, totalFiles: 1 };
        await repo.putSignature({ ...sig(`gh:acme/q|${"2".repeat(64)}`, "k1"), payload });
        const pages: string[][] = [];
        let after = 0;
        for (;;) {
          const page = await repo.listUnsignedVersions("k1", after, 2);
          if (page.last === null) break;
          expect(page.last).toBeGreaterThan(after);
          after = page.last;
          pages.push(digits(page));
        }
        expect(pages).toEqual([["1"], ["3", "4"], ["5"]]);
        expect(await repo.listUnsignedVersions("k1", after, 2)).toEqual({ versions: [], last: null });
        // A window with nothing to sign still moves the cursor.
        await repo.putSignature({ ...sig(`gh:acme/p|${"1".repeat(64)}`, "k1"), payload });
        const empty = await repo.listUnsignedVersions("k1", 0, 2);
        expect(empty.versions).toEqual([]);
        expect(empty.last).not.toBeNull();
      });
    });

    it("F-5, F-6, F-7: filters and counts plugins by their current version's contents", async () => {
      const add = async (name: string, contents: Record<string, unknown> | undefined, extra: Partial<Item> = {}) => {
        const it = item(name, 1, { kind: "plugin", ...extra });
        await repo.upsertItem(it);
        await repo.addVersion(version(it.id, DIGEST_A));
        const report = { scan_status: "passed", ...(contents ? { facts: { contents } } : {}) };
        await repo.putScan({ itemId: it.id, digest: DIGEST_A, report: report as never, label: "No findings" });
      };
      await add("mod", { mods: 1, hooks: 2, agents: 0, commands: null });
      await add("agent", { mods: 0, hooks: 0, agents: 3, commands: "7" });
      await add("unchecked", undefined);
      await add("skillful", { mods: 1 }, { kind: "skill" });

      const ids = async (contains: "mods" | "hooks" | "agents" | "commands") =>
        (await repo.searchItems({ contains, limit: 10, offset: 0 })).items.map((i) => i.name);
      expect(await ids("mods")).toEqual(["mod"]);
      expect(await ids("agents")).toEqual(["agent"]);
      expect(await ids("commands")).toEqual([]);
      expect(await repo.contentCounts({})).toEqual({ counts: { mods: 1, commands: 0, agents: 1, hooks: 1 }, unchecked: 1 });
      expect(await repo.contentCounts({ idScope: "gh:acme/agent" })).toEqual({ counts: { mods: 0, commands: 0, agents: 1, hooks: 0 }, unchecked: 0 });

      // A newer version that has no scan yet makes the plugin unchecked again.
      await repo.addVersion(version("gh:acme/mod", DIGEST_B));
      expect(await ids("mods")).toEqual([]);
      expect((await repo.contentCounts({})).unchecked).toBe(2);
    });

    it("F-14: an unfiltered search still returns every listed item", async () => {
      await repo.upsertItem(item("plain", 1, { kind: "plugin" }));
      expect((await repo.searchItems({ limit: 10, offset: 0 })).total).toBe(1);
    });
  });
}

describe.skipIf(!databaseUrl)("least privilege (postgres)", () => {
  let pg: PostgresIndexRepository;
  beforeAll(async () => {
    pg = PostgresIndexRepository.fromConnectionString(databaseUrl!);
    await applyMigrations(pg.pool);
    await pg.pool.query("TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags, signatures CASCADE");
    await pg.upsertItem(item("pdf", 10));
    await pg.putCrawlState({ key: "topic", updatedAt: "2026-12-01T00:00:00.000Z" });
  });
  afterAll(async () => {
    await pg.pool.end();
  });

  /** Runs fn on one client in a transaction under `role`, then rolls back. */
  async function asRole<T>(role: string, fn: (repo: PostgresIndexRepository, run: (sql: string) => Promise<unknown>) => Promise<T>): Promise<T> {
    const client = await pg.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE ${role}`);
      return await fn(pg.onClient(client), (sql) => client.query(sql));
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  it("index_scanner can claim and put scans but cannot read items", async () => {
    await pg.enqueueScan("gh:acme/pdf", DIGEST_A, "archives/pdf");
    await asRole("index_scanner", async (repo) => {
      expect((await repo.claimScan())?.digest).toBe(DIGEST_A);
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report: {} as never, label: "clean" });
      await repo.completeScan("gh:acme/pdf", DIGEST_A);
    });
    await expect(asRole("index_scanner", (_repo, run) => run("SELECT * FROM items"))).rejects.toThrow(/permission denied/);
  });

  it("index_scanner replaces a stored scan only for a queued version, and cannot repoint the queue", async () => {
    const scan = { itemId: "gh:acme/pdf", digest: DIGEST_A, report: { scan_status: "passed" } as never, label: "old" };
    await pg.putScan(scan);
    await pg.enqueueScan(scan.itemId, DIGEST_A, "archives/pdf");
    await asRole("index_scanner", async (repo) => {
      await repo.putScan({ ...scan, label: "new" });
      expect((await repo.getScan(scan.itemId, DIGEST_A))?.label).toBe("new");
    });
    await pg.completeScan(scan.itemId, DIGEST_A);
    await expect(asRole("index_scanner", (repo) => repo.putScan({ ...scan, label: "new" }))).rejects.toThrow(/only for a queued version/);
    await expect(asRole("index_scanner", (_r, run) => run("UPDATE scan_queue SET item_id = 'gh:acme/pdf'"))).rejects.toThrow(/permission denied/);
    await pg.pool.query("DELETE FROM scans");
  });

  it("index_crawler writes the crawl's tables and nothing else", async () => {
    await asRole("index_crawler", async (repo) => {
      await repo.markCopies();
      await repo.upsertItem(item("crawled", 1));
      expect(await repo.getItem("gh:acme/crawled")).not.toBeNull();
      await repo.enqueueScan("gh:acme/crawled", DIGEST_A, "archives/c");
      await repo.appendEvent({ at: "2026-12-01T00:00:00.000Z", type: "new-item", itemId: "gh:acme/crawled" });
      await repo.putCrawlState({ key: "k", updatedAt: "2026-12-01T00:00:00.000Z" });
      await repo.getFlags();
      // Upstream malware blocks (migration 019): add once, read whether one exists; never change or remove.
      expect(await repo.addBlock({ itemId: "mcp:io.x/bad", reason: "r", at: "2026-12-01T00:00:00.000Z" })).toBe(true);
      expect(await repo.addBlock({ itemId: "mcp:io.x/bad", reason: "other", at: "2026-12-01T00:00:00.000Z" })).toBe(false);
      expect(await repo.hasBlock("mcp:io.x/bad")).toBe(true);
      // The registry's counts (migration 021): the crawler writes and rewrites them.
      await repo.putMcpOffers("gh:acme/crawled", { remotes: 1, packages: 0 });
      await repo.putMcpOffers("gh:acme/crawled", { remotes: 2, packages: 0 });
    });
    for (const sql of [
      "SELECT * FROM scans",
      "SELECT archive_key FROM scan_queue",
      "SELECT * FROM signatures",
      "SELECT * FROM blocklist",
      "UPDATE blocklist SET reason = 'x'",
      "DELETE FROM blocklist",
      "INSERT INTO scans (item_id, digest, report, label) VALUES ('x', 'd', '{}', 'l')",
      "DELETE FROM items",
      "UPDATE versions SET files = 0",
      "UPDATE flags SET value = true",
    ]) {
      await expect(asRole("index_crawler", (_r, run) => run(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });

  it("index_reader can search but cannot read scan_queue or crawl_state, or write", async () => {
    await asRole("index_reader", async (repo) => {
      expect((await repo.searchItems({ q: "pdf", limit: 10, offset: 0 })).total).toBe(1);
    });
    await expect(asRole("index_reader", (_r, run) => run("SELECT * FROM scan_queue"))).rejects.toThrow(/permission denied/);
    await expect(asRole("index_reader", (_r, run) => run("SELECT * FROM crawl_state"))).rejects.toThrow(/permission denied/);
    await expect(
      asRole("index_reader", (_r, run) =>
        run("INSERT INTO items (id, kind, name, first_seen) VALUES ('x', 'skill', 'x', now())"),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe.skipIf(!databaseUrl)("signatures least privilege (postgres)", () => {
  let pg: PostgresIndexRepository;
  beforeAll(async () => {
    pg = PostgresIndexRepository.fromConnectionString(databaseUrl!);
    await applyMigrations(pg.pool);
    await pg.pool.query("TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags, signatures CASCADE");
    await pg.upsertItem(item("pdf", 10));
    await pg.addVersion(version("gh:acme/pdf", DIGEST_A));
    await pg.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report: { scan_status: "passed", critical_count: 0, warning_count: 0, scanned_files: 1, total_files: 1 } as never, label: "Clean" });
  });
  afterAll(async () => {
    await pg.pool.end();
  });

  async function asRole<T>(role: string, fn: (repo: PostgresIndexRepository, run: (sql: string) => Promise<unknown>) => Promise<T>): Promise<T> {
    const client = await pg.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE ${role}`);
      return await fn(pg.onClient(client), (sql) => client.query(sql));
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const stored = {
    kind: "version" as const,
    subject: `gh:acme/pdf|${DIGEST_A}`,
    keyId: "k1",
    payload: { itemId: "gh:acme/pdf" },
    signature: "c2ln",
    signedAt: "2026-12-07T00:00:00.000Z",
  };

  it("index_signer reads the index, signs, and cannot write anything else", async () => {
    await asRole("index_signer", async (repo) => {
      expect((await repo.listUnsignedVersions("k1")).versions.length).toBe(1);
      expect(await repo.blocklist()).toEqual([]);
      const payload = { scanLabel: "Clean", scanStatus: "no-findings", criticalCount: 0, warningCount: 0, scannedFiles: 1, totalFiles: 1 };
      await repo.putSignature({ ...stored, payload });
      await repo.putSignature({ ...stored, payload, signature: "dXBk" });
      expect((await repo.getSignature("version", stored.subject, "k1"))?.signature).toBe("dXBk");
      expect((await repo.listUnsignedVersions("k1")).versions.length).toBe(0);
    });
    await expect(
      asRole("index_signer", (_r, run) => run("INSERT INTO items (id, kind, name, first_seen) VALUES ('x', 'skill', 'x', now())")),
    ).rejects.toThrow(/permission denied/);
    await expect(asRole("index_signer", (_r, run) => run("DELETE FROM signatures"))).rejects.toThrow(/permission denied/);
    await expect(asRole("index_signer", (_r, run) => run("INSERT INTO scans (item_id, digest, report, label) VALUES ('x','y','{}','z')"))).rejects.toThrow(/permission denied/);
    await expect(asRole("index_signer", (_r, run) => run("SELECT * FROM scan_queue"))).rejects.toThrow(/permission denied/);
    await expect(asRole("index_signer", (_r, run) => run("SELECT * FROM crawl_state"))).rejects.toThrow(/permission denied/);
  });

  it("index_reader reads signatures and cannot write them", async () => {
    await pg.putSignature(stored);
    try {
      await asRole("index_reader", async (repo) => {
        expect((await repo.getSignature("version", stored.subject, "k1"))?.signature).toBe("c2ln");
      });
      await expect(asRole("index_reader", (repo) => repo.putSignature({ ...stored, keyId: "k9" }))).rejects.toThrow(/permission denied/);
      await expect(asRole("index_reader", (_r, run) => run("UPDATE signatures SET signature = 'x'"))).rejects.toThrow(/permission denied/);
    } finally {
      await pg.pool.query("TRUNCATE signatures");
    }
  });

  it("index_reader runs every repository method the read API uses", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    await pg.appendEvent({ at, type: "new-version", itemId: "gh:acme/pdf", digest: DIGEST_A });
    await pg.setFlag("firstPartyOnly", true);
    await pg.block({ itemId: "gh:acme/pdf", reason: "r", at });
    await pg.putSignature({ ...stored, keyId: "k1" });
    try {
      await asRole("index_reader", async (repo) => {
        expect((await repo.getFlags()).firstPartyOnly).toBe(true);
        expect((await repo.searchItems({ q: "pdf", idScope: "gh:acme/pdf", limit: 5, offset: 0 })).total).toBe(1);
        expect((await repo.getItem("gh:acme/pdf"))?.id).toBe("gh:acme/pdf");
        expect(await repo.currentDigest("gh:acme/pdf")).toBe(DIGEST_A);
        expect((await repo.getVersion("gh:acme/pdf", DIGEST_A))?.digest).toBe(DIGEST_A);
        expect((await repo.listVersions("gh:acme/pdf", 5)).length).toBe(1);
        expect((await repo.currentScanSummaries(["gh:acme/pdf"]))[0]?.status).toBe("passed");
        expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.label).toBe("Clean");
        expect((await repo.eventsSince(0, 10)).length).toBe(1);
        expect((await repo.getSignature("version", stored.subject, "k1"))?.signature).toBe("c2ln");
      });
    } finally {
      await pg.pool.query("TRUNCATE events, blocklist, flags, signatures");
      await pg.pool.query("UPDATE event_counter SET n = 0");
    }
  });

  it("the migration creates index_signer", async () => {
    const roles = await pg.pool.query("SELECT rolname FROM pg_roles WHERE rolname = 'index_signer'");
    expect(roles.rowCount).toBe(1);
  });
});


describe("migration 015", () => {
  it.skipIf(!databaseUrl)("F-5: queues the current version of plugins without contents, and nothing else", async () => {
    const repo = PostgresIndexRepository.fromConnectionString(databaseUrl!);
    try {
      await applyMigrations(repo.pool);
      await repo.pool.query("TRUNCATE items, versions, scans, scan_queue, events RESTART IDENTITY CASCADE");
      const add = async (name: string, kind: Item["kind"], contents?: object) => {
        const it = item(name, 1, { kind });
        await repo.upsertItem(it);
        for (const digest of [DIGEST_A, DIGEST_B]) {
          await repo.addVersion(version(it.id, digest));
          const report = { scan_status: "passed", ...(contents ? { facts: { contents } } : {}) };
          await repo.putScan({ itemId: it.id, digest, report: report as never, label: "No findings" });
        }
      };
      await add("old", "plugin");
      await add("done", "plugin", { mods: 0 });
      await add("skill", "skill");
      await repo.pool.query(readFileSync(new URL("../migrations/015_plugin_contents.sql", import.meta.url), "utf8"));
      const queued = await repo.pool.query("SELECT item_id, digest FROM scan_queue");
      expect(queued.rows).toEqual([{ item_id: "gh:acme/old", digest: DIGEST_B }]);
    } finally {
      await repo.pool.end();
    }
  });
});

describe("migrate", () => {
  it.skipIf(!databaseUrl)("is idempotent and creates the roles", async () => {
    const repo = PostgresIndexRepository.fromConnectionString(databaseUrl!);
    try {
      await applyMigrations(repo.pool);
      expect(await applyMigrations(repo.pool)).toEqual([]);
      const roles = await repo.pool.query("SELECT rolname FROM pg_roles WHERE rolname IN ('index_scanner','index_reader')");
      expect(roles.rowCount).toBe(2);
    } finally {
      await repo.pool.end();
    }
  });
});

describe("search words", () => {
  it("migration 023 stores exactly the expression in the code", () => {
    const sql = readFileSync(new URL("../migrations/023_search_words.sql", import.meta.url), "utf8");
    expect(sql).toContain(`  ${SEARCH_WORDS_SQL}\n) STORED;`);
  });

  it("every vendor namespace has the two labels the search order compares", () => {
    for (const ns of VENDOR_NS) expect(ns.split(".")).toHaveLength(2);
  });
});
