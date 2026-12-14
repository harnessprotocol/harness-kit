import { describe, expect, it, vi } from "vitest";
import { MemoryIndexRepository } from "../src/index.js";
import type { IndexRepository, Item } from "../src/index.js";
import { main, runAdmin } from "../src/bin/admin.js";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const now = () => NOW;
const DIGEST = "a".repeat(64);

function item(id: string, extra: Partial<Item> = {}): Item {
  return {
    id,
    kind: "skill",
    name: id.split("/").pop()!,
    description: "",
    sources: [id],
    firstSeen: "2026-12-01T00:00:00.000Z",
    status: "active",
    ...extra,
  };
}

async function setup(): Promise<IndexRepository> {
  const repo = new MemoryIndexRepository();
  await repo.upsertItem(item("gh:acme/pdf"));
  return repo;
}

const run = (argv: string[], repo: IndexRepository) => runAdmin(argv, repo, now);

describe("admin delist", () => {
  it("delist hides from search and appends delisted", async () => {
    const repo = await setup();
    const out = await run(["delist", "gh:acme/pdf", "--reason", "malware"], repo);
    expect(out).toContain("delisted gh:acme/pdf");
    expect((await repo.getItem("gh:acme/pdf"))?.status).toBe("delisted");
    expect((await repo.getItem("gh:acme/pdf"))?.delistReason).toBe("malware");
    expect((await repo.searchItems({ limit: 10, offset: 0 })).total).toBe(0);
    expect(await repo.eventsSince(0, 10)).toEqual([
      { seq: 1, at: NOW.toISOString(), type: "delisted", itemId: "gh:acme/pdf", reason: "malware" },
    ]);
  });

  it("delisting the listed copy lists another at once", async () => {
    const repo = await setup();
    await repo.upsertItem({ ...(await repo.getItem("gh:acme/pdf"))!, id: "gh:acme/pdf-copy", stars: 0 });
    for (const id of ["gh:acme/pdf", "gh:acme/pdf-copy"]) {
      await repo.addVersion({ itemId: id, digest: "e".repeat(64), installedDigest: "e".repeat(64), files: 1, indexedAt: NOW.toISOString() });
    }
    await repo.markCopies();
    await run(["delist", "gh:acme/pdf", "--reason", "malware"], repo);
    expect((await repo.getItem("gh:acme/pdf-copy"))?.copyOf).toBeUndefined();
  });

  it("delisting an already delisted item is a no-op that says so", async () => {
    const repo = await setup();
    await run(["delist", "gh:acme/pdf", "--reason", "malware"], repo);
    const out = await run(["delist", "gh:acme/pdf", "--reason", "again"], repo);
    expect(out).toContain("already delisted");
    expect(await repo.eventsSince(0, 10)).toHaveLength(1);
    expect((await repo.getItem("gh:acme/pdf"))?.delistReason).toBe("malware");
  });

  it("keeps versions and rejects an unknown item", async () => {
    const repo = await setup();
    await repo.addVersion({ itemId: "gh:acme/pdf", digest: DIGEST, installedDigest: DIGEST, files: 1, indexedAt: NOW.toISOString() });
    await run(["delist", "gh:acme/pdf", "--reason", "x"], repo);
    expect(await repo.getVersion("gh:acme/pdf", DIGEST)).not.toBeNull();
    await expect(run(["delist", "gh:acme/nope", "--reason", "x"], repo)).rejects.toThrow("no such item");
  });

  it("releases copies: clears the etag of repos held as sources", async () => {
    const repo = new MemoryIndexRepository();
    await repo.upsertItem(item("gh:acme/pdf", { sources: ["gh:acme/pdf", "gh:Fork/pdf-copy/skills/pdf"] }));
    await repo.putCrawlState({ key: "repo:fork/pdf-copy", etag: "W/1", cursor: "{}", updatedAt: "2026-12-01T00:00:00.000Z" });
    await run(["delist", "gh:acme/pdf", "--reason", "x"], repo);
    expect(await repo.getCrawlState("repo:fork/pdf-copy")).toEqual({ key: "repo:fork/pdf-copy", cursor: "{}", updatedAt: NOW.toISOString() });
  });

  it("delisting a missing item does not release copies", async () => {
    const repo = new MemoryIndexRepository();
    await repo.upsertItem(item("gh:acme/pdf", { status: "missing", sources: ["gh:acme/pdf", "gh:fork/pdf-copy"] }));
    await repo.putCrawlState({ key: "repo:fork/pdf-copy", etag: "W/1", updatedAt: "2026-12-01T00:00:00.000Z" });
    const out = await run(["delist", "gh:acme/pdf", "--reason", "x"], repo);
    expect(out).toContain("delisted");
    expect((await repo.getCrawlState("repo:fork/pdf-copy"))?.etag).toBe("W/1");
  });
});

describe("admin block and unblock", () => {
  it("block appends blocked and appears in blocklist()", async () => {
    const repo = await setup();
    const out = await run(["block", "gh:acme/pdf", "--digest", DIGEST, "--reason", "bad build"], repo);
    expect(out).toContain("blocked gh:acme/pdf");
    expect(out).toContain("signer");
    expect(await repo.blocklist()).toEqual([{ itemId: "gh:acme/pdf", digest: DIGEST, reason: "bad build", at: NOW.toISOString() }]);
    expect((await repo.eventsSince(0, 10))[0]).toMatchObject({ type: "blocked", itemId: "gh:acme/pdf", digest: DIGEST, reason: "bad build" });
  });

  it("block without a digest stores no digest key, and an unknown item warns", async () => {
    const repo = await setup();
    const out = await run(["block", "gh:acme/unseen", "--reason", "pre-emptive"], repo);
    expect(out).toMatch(/warning: .*not in the index/);
    const [entry] = await repo.blocklist();
    expect(Object.keys(entry!)).not.toContain("digest");
    const known = await run(["block", "gh:acme/pdf", "--reason", "r"], repo);
    expect(known).not.toContain("warning");
  });

  it("memory block() never keeps an explicit undefined digest", async () => {
    const repo = new MemoryIndexRepository();
    await repo.block({ itemId: "gh:a/b", digest: undefined, reason: "r", at: NOW.toISOString() });
    expect(Object.keys((await repo.blocklist())[0]!)).not.toContain("digest");
  });

  it("unblock removes the entry, appends unblocked, and says so when nothing matches", async () => {
    const repo = await setup();
    await run(["block", "gh:acme/pdf", "--digest", DIGEST, "--reason", "r"], repo);
    const miss = await run(["unblock", "gh:acme/pdf", "--reason", "oops"], repo);
    expect(miss).toContain("no matching blocklist entry");
    expect(await repo.blocklist()).toHaveLength(1);
    const out = await run(["unblock", "gh:acme/pdf", "--digest", DIGEST, "--reason", "false positive"], repo);
    expect(out).toContain("unblocked gh:acme/pdf");
    expect(out).toContain("signer");
    expect(await repo.blocklist()).toEqual([]);
    const types = (await repo.eventsSince(0, 10)).map((e) => e.type);
    expect(types).toEqual(["blocked", "unblocked"]);
  });
});

/** Wraps a repository so the second of two named writes throws once, after the first has landed. */
function crashBetween(repo: IndexRepository, methods: [string, string]): IndexRepository {
  let calls = 0;
  let armed = true;
  return new Proxy(repo, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      const fn = value as (...a: unknown[]) => unknown;
      if (typeof prop !== "string" || !methods.includes(prop)) return fn.bind(target);
      return async (...args: unknown[]) => {
        if (armed && ++calls === 2) {
          armed = false;
          throw new Error("simulated crash");
        }
        return fn.apply(target, args);
      };
    },
  });
}

describe("admin partial-failure healing", () => {
  it("delist: a crash after the event is completed by a re-run, with at most one extra event", async () => {
    const real = await setup();
    const flaky = crashBetween(real, ["upsertItem", "appendEvent"]);
    await expect(run(["delist", "gh:acme/pdf", "--reason", "malware"], flaky)).rejects.toThrow("simulated crash");
    const out = await run(["delist", "gh:acme/pdf", "--reason", "malware"], flaky);
    expect(out).toContain("delisted gh:acme/pdf");
    expect((await real.getItem("gh:acme/pdf"))?.status).toBe("delisted");
    expect((await real.eventsSince(0, 10)).filter((e) => e.type === "delisted").length).toBeLessThanOrEqual(2);
    expect(await run(["delist", "gh:acme/pdf", "--reason", "malware"], flaky)).toContain("already delisted");
    expect((await real.eventsSince(0, 10)).filter((e) => e.type === "delisted").length).toBeLessThanOrEqual(2);
  });

  it("unblock: a crash after the event is completed by a re-run, with at most one extra event", async () => {
    const real = await setup();
    await run(["block", "gh:acme/pdf", "--reason", "r"], real);
    const flaky = crashBetween(real, ["unblock", "appendEvent"]);
    await expect(run(["unblock", "gh:acme/pdf", "--reason", "fp"], flaky)).rejects.toThrow("simulated crash");
    expect(await run(["unblock", "gh:acme/pdf", "--reason", "fp"], flaky)).toContain("unblocked gh:acme/pdf");
    expect(await real.blocklist()).toEqual([]);
    expect((await real.eventsSince(0, 10)).filter((e) => e.type === "unblocked").length).toBeLessThanOrEqual(2);
    expect(await run(["unblock", "gh:acme/pdf", "--reason", "fp"], flaky)).toContain("nothing changed");
  });
});

describe("admin pause and status", () => {
  it("pause crawl on sets crawlPaused", async () => {
    const repo = await setup();
    expect(await run(["pause", "crawl", "on"], repo)).toContain("crawlPaused: on");
    expect((await repo.getFlags()).crawlPaused).toBe(true);
    await run(["pause", "crawl", "off"], repo);
    expect((await repo.getFlags()).crawlPaused).toBe(false);
  });

  it("pause first-party-only sets firstPartyOnly", async () => {
    const repo = await setup();
    await run(["pause", "first-party-only", "on"], repo);
    expect((await repo.getFlags()).firstPartyOnly).toBe(true);
  });

  it("status prints flags, counts by status and blocklist size", async () => {
    const repo = await setup();
    await repo.upsertItem(item("gh:acme/gone", { status: "missing" }));
    await repo.upsertItem(item("gh:acme/bad", { status: "delisted", delistReason: "x" }));
    await run(["pause", "crawl", "on"], repo);
    await run(["block", "mcp:x", "--reason", "r"], repo);
    const out = await run(["status"], repo);
    expect(out).toContain("crawlPaused: on");
    expect(out).toContain("firstPartyOnly: off");
    expect(out).toContain("active: 1");
    expect(out).toContain("missing: 1");
    expect(out).toContain("delisted: 1");
    expect(out).toContain("blocklist: 1");
  });
});

describe("admin argument validation", () => {
  it("reason is required, 1-500 chars, with no control characters", async () => {
    const repo = await setup();
    await expect(run(["delist", "gh:acme/pdf"], repo)).rejects.toThrow("--reason is required");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "   "], repo)).rejects.toThrow("--reason");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "x".repeat(501)], repo)).rejects.toThrow("500");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "a\u0000b"], repo)).rejects.toThrow("control");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "a\u001bb"], repo)).rejects.toThrow("control");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "ok\u202Eevil"], repo)).rejects.toThrow("control");
    await expect(run(["delist", "gh:acme/pdf", "--reason", "zero\u200Bwidth"], repo)).rejects.toThrow("control");
    await expect(run(["block", "gh:acme/pdf", "--reason"], repo)).rejects.toThrow("--reason");
    expect((await repo.getItem("gh:acme/pdf"))?.status).toBe("active");
  });

  it("normalizes whitespace in the reason", async () => {
    const repo = await setup();
    await run(["delist", "gh:acme/pdf", "--reason", "  two\t\nlines   here "], repo);
    expect((await repo.getItem("gh:acme/pdf"))?.delistReason).toBe("two lines here");
  });

  it("validates item ids and digests", async () => {
    const repo = await setup();
    for (const id of ["acme/pdf", "gh:acme", "gh:acme/pdf/../x", "gh:acme/pdf/", "mcp:", "gh:ac me/pdf", "gh:acme/pdf\u0000"]) {
      await expect(run(["delist", id, "--reason", "r"], repo)).rejects.toThrow("invalid item id");
    }
    await expect(run(["block", "mcp:io.github.x/y", "--digest", "ABC", "--reason", "r"], repo)).rejects.toThrow("digest");
    await run(["block", "mcp:io.github.x/y", "--reason", "r"], repo);
    await run(["block", "gh:acme/pdf/skills/a", "--reason", "r"], repo);
  });

  it("accepts the ids the crawler stores: spaces, Unicode, up to 500 characters", async () => {
    const repo = await setup();
    const long = `gh:acme/pdf/${"p".repeat(500 - "gh:acme/pdf/".length)}`;
    for (const id of ["gh:acme/pdf/skills/My Tool", "gh:acme/pdf/skills/工具", long]) {
      await repo.upsertItem(item(id));
      await run(["delist", id, "--reason", "r"], repo);
      expect((await repo.getItem(id))?.status, id).toBe("delisted");
      await run(["block", id, "--reason", "r"], repo);
    }
    for (const id of [`${long}x`, "gh:acme/pdf/a\u0085b", "gh:acme/pdf/a\u0007b"]) {
      await expect(run(["delist", id, "--reason", "r"], repo), id).rejects.toThrow("invalid item id");
    }
  });

  it("rejects unknown commands, flags, duplicates and extra arguments with usage", async () => {
    const repo = await setup();
    for (const argv of [
      [],
      ["frobnicate"],
      ["status", "extra"],
      ["delist", "gh:acme/pdf", "--reason", "r", "--force"],
      ["delist", "gh:acme/pdf", "--reason", "r", "--reason", "s"],
      ["delist", "gh:acme/pdf", "--digest", DIGEST, "--reason", "r"],
      ["delist", "--reason", "r"],
      ["pause", "crawl"],
      ["pause", "crawl", "maybe"],
      ["pause", "nothing", "on"],
    ]) {
      await expect(run(argv, repo)).rejects.toThrow(/usage|Usage/);
    }
  });
});

describe("admin main", () => {
  it("runs nothing on import and fails without DATABASE_URL, without echoing secrets", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(log).not.toHaveBeenCalled();
    await expect(main(["status"], {})).rejects.toThrow("DATABASE_URL is required");
    log.mockRestore();
    error.mockRestore();
  });

  it("runs a command against a repository and returns the text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const repo = await setup();
    const out = await main(["status"], { DATABASE_URL: "postgres://user:pw@host/db" }, { repo });
    expect(out).toContain("active: 1");
    expect(out).not.toContain("pw");
    expect(log).toHaveBeenCalledWith(out);
    log.mockRestore();
  });
});
