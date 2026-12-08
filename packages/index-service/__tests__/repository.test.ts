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
        "TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags RESTART IDENTITY CASCADE",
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
      await repo.putScan({ itemId: "gh:acme/pdf", digest: DIGEST_A, report, label: "second write" });
      expect((await repo.getScan("gh:acme/pdf", DIGEST_A))?.label).toBe("clean");
      expect(await repo.getScan("gh:acme/pdf", "b".repeat(64))).toBeNull();
    });
  });
}

describe.skipIf(!databaseUrl)("least privilege (postgres)", () => {
  let pg: PostgresIndexRepository;
  beforeAll(async () => {
    pg = PostgresIndexRepository.fromConnectionString(databaseUrl!);
    await applyMigrations(pg.pool);
    await pg.pool.query("TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags CASCADE");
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
