import { describe, expect, it } from "vitest";
import { judgeIndex } from "../src/crawl/judge.js";
import { MemoryIndexRepository } from "../src/memory.js";
import { applyMigrations } from "../src/migrate.js";
import { PostgresIndexRepository } from "../src/postgres.js";
import type { Item } from "../src/types.js";

const AT = "2026-12-15T00:00:00.000Z";
const server = (name: string, over: Partial<Item> = {}): Item => ({
  id: `mcp:${name}`, kind: "mcp-server", name, description: "Searches invoices.", sources: ["mcp-registry"], firstSeen: AT, status: "active", ...over,
});
const remote = (url: string) => ({ kind: "mcp", remotes: [{ type: "streamable-http", url, headers: false }], packages: [] });

describe("gone repos", () => {
  it("unlists an entry whose repo GitHub says does not exist, and counts the other unjudged ones apart", async () => {
    const repo = new MemoryIndexRepository();
    await repo.upsertItem(server("io.github.o/gone", { repo: "o/gone" }));
    await repo.upsertItem(server("io.github.o/failed", { repo: "o/failed" }));
    await repo.upsertItem(server("io.github.o/unknown", { repo: "o/unknown" }));
    await repo.addCandidates(["o/gone", "o/failed"], "mcp", AT);
    await repo.recordRefresh(new Map([["o/gone", { head: null, stars: 0, gone: true }], ["o/failed", null]]), AT);
    const r = await judgeIndex(repo, new Date(AT), false);
    expect(r.unlisted).toEqual({ "repo-gone": { "mcp-server": 1 } });
    expect([r.mcpUnchecked, r.mcpNoRecord]).toEqual([1, 1]);
  });
});

describe("one listing per remote URL", () => {
  it("shows the publisher whose domain serves the URL, and leaves templated URLs alone", async () => {
    const repo = new MemoryIndexRepository();
    await repo.upsertItem(server("com.aaa/copy", { stars: 500, install: remote("https://mcp.acme.com/mcp") }));
    await repo.upsertItem(server("com.acme/own", { install: remote("https://mcp.acme.com/mcp") }));
    await repo.upsertItem(server("com.one/t", { install: remote("https://{host}/mcp") }));
    await repo.upsertItem(server("com.two/t", { install: remote("https://{host}/mcp") }));
    await repo.markCopies();
    const shown = (await repo.searchItems({ limit: 10, offset: 0 })).items.map((i) => i.id).sort();
    expect(shown).toEqual(["mcp:com.acme/own", "mcp:com.one/t", "mcp:com.two/t"]);
  });
});

describe.skipIf(!process.env.INDEX_TEST_DATABASE_URL)("postgres", () => {
  it("records a gone repo and shows one listing per remote URL", async () => {
    const pg = PostgresIndexRepository.fromConnectionString(process.env.INDEX_TEST_DATABASE_URL!);
    await applyMigrations(pg.pool);
    await pg.pool.query("TRUNCATE items, candidates CASCADE");
    await pg.addCandidates(["o/gone", "o/back"], "mcp", AT);
    await pg.recordRefresh(new Map([["o/gone", { head: null, stars: 0, gone: true }], ["o/back", { head: null, stars: 0, gone: true }]]), AT);
    await pg.recordRefresh(new Map([["o/gone", null], ["o/back", { head: null, stars: 4 }]]), AT);
    expect((await pg.getCandidate("o/gone"))?.gone).toBe(true);
    expect((await pg.getCandidate("o/back"))?.gone).toBeUndefined();
    await pg.upsertItem(server("com.aaa/copy", { stars: 500, install: remote("https://mcp.acme.com/mcp") }));
    await pg.upsertItem(server("com.acme/own", { install: remote("https://mcp.acme.com/mcp") }));
    await pg.upsertItem(server("com.one/t", { install: remote("https://{host}/mcp") }));
    await pg.upsertItem(server("com.two/t", { install: remote("https://{host}/mcp") }));
    await pg.markCopies();
    const shown = (await pg.searchItems({ limit: 10, offset: 0 })).items.map((i) => i.id).sort();
    expect(shown).toEqual(["mcp:com.acme/own", "mcp:com.one/t", "mcp:com.two/t"]);
    await pg.pool.end();
  });
});
