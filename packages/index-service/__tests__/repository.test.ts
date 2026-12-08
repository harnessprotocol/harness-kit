import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryIndexRepository, PostgresIndexRepository, applyMigrations } from "../src/index.js";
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

interface Harness {
  name: string;
  setup(): Promise<IndexRepository>;
  teardown?(): Promise<void>;
}

const harnesses: Harness[] = [
  { name: "memory", setup: async () => new MemoryIndexRepository() },
];

if (databaseUrl) {
  let pg: PostgresIndexRepository;
  harnesses.push({
    name: "postgres",
    async setup() {
      pg ??= PostgresIndexRepository.fromConnectionString(databaseUrl);
      await applyMigrations(pg.pool);
      await pg.pool.query(
        "TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags RESTART IDENTITY CASCADE",
      );
      return pg;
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

    it("addVersion is idempotent per digest", async () => {
      await repo.upsertItem(item("pdf", 1));
      expect(await repo.addVersion(version("gh:acme/pdf", DIGEST_A))).toBe(true);
      expect(await repo.addVersion(version("gh:acme/pdf", DIGEST_A))).toBe(false);
      expect((await repo.latestVersion("gh:acme/pdf"))?.digest).toBe(DIGEST_A);
    });

    it("events are gap-free", async () => {
      const seqs: number[] = [];
      for (const type of ["new-item", "new-version", "missing"] as const) {
        seqs.push((await repo.appendEvent({ at: "2026-12-01T00:00:00.000Z", type, itemId: "gh:acme/pdf" })).seq);
      }
      expect(seqs).toEqual([1, 2, 3]);
      expect((await repo.eventsSince(1, 10)).map((e) => e.seq)).toEqual([2, 3]);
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

    it("round-trips items, including excerpt, and keeps firstSeen on update", async () => {
      await repo.upsertItem(item("pdf", 10, { excerpt: "Reads PDFs", repo: "acme/pdf", license: "MIT" }));
      await repo.upsertItem(item("pdf", 12, { firstSeen: "2026-12-05T00:00:00.000Z" }));
      const got = await repo.getItem("gh:acme/pdf");
      expect(got?.firstSeen).toBe("2026-12-01T00:00:00.000Z");
      expect(got?.stars).toBe(12);
      expect(got?.excerpt).toBeUndefined();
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
      expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.label).toBe("clean");
      expect(await repo.getScan("gh:acme/pdf", "b".repeat(64))).toBeNull();
    });
  });
}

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
