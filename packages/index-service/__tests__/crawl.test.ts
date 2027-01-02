import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { fileDigest, skillDirectoryDigest } from "@harness-kit/core";
import { MemoryIndexRepository } from "../src/memory.js";
import { PostgresIndexRepository } from "../src/postgres.js";
import { applyMigrations } from "../src/migrate.js";
import type { IndexRepository } from "../src/repository.js";
import type { PoolClient } from "pg";
import { MemoryBlobStore } from "../src/blobs.js";
import { MemoryImageStore } from "../src/covers.js";
import { createHash, randomBytes } from "node:crypto";
import sharp from "sharp";
import { crawl, CRAWL_RULES, LISTED_OVERDUE_MS, type CrawlDeps } from "../src/crawl.js";
import { licenseAllowsExcerpt } from "../src/licenses.js";
import { packFiles } from "../src/crawl/pack.js";
import { extractArchive, DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, INDEX_CAPS } from "../src/archive.js";
import { ArchiveTooLarge, RateLimited, SEARCH_PAGE_SIZE, type GitHubApi, type HeadResult, type RepoMeta, type SearchKind, type SearchPage } from "../src/github.js";
import { MAX_CODE_SIZE, SWEEP_CYCLE_MS, SWEEP_QUERIES, sweepKey, type SweepQuery } from "../src/crawl/sweep.js";
import { runAdmin } from "../src/bin/admin.js";
import { runScanJob } from "../src/scan-job.js";
import type { Item, RepoHead } from "../src/types.js";
import { readdirSync, readFileSync } from "node:fs";
import { BAR, JUDGED_KEY, meetsBar, verdict, type BarReason } from "../src/crawl/bar.js";
import { delist } from "../src/crawl/ops.js";
import { judgeIndex } from "../src/crawl/judge.js";

const enc = new TextEncoder();
const DEFAULT_PUSHED = "2026-11-01T00:00:00.000Z";

type FakeRepo = {
  commit: string;
  files: Record<string, string>;
  /** Files that are not text. */
  binaries?: Record<string, Uint8Array>;
  meta?: Partial<RepoMeta>;
  gone?: boolean;
  tooLarge?: boolean;
  hang?: boolean;
  /** Symlink entries: path → target. */
  links?: Record<string, string>;
};

async function buildTar(files: Record<string, string>, links: Record<string, string>, prefix: string): Promise<Uint8Array> {
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  pack.on("data", (c) => chunks.push(c as Buffer));
  const done = new Promise<void>((resolve) => pack.on("end", () => resolve()));
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    await new Promise<void>((res, rej) => pack.entry({ name: `${prefix}/${path}`, size: body.length }, body, (e) => (e ? rej(e) : res())));
  }
  for (const [path, target] of Object.entries(links)) {
    await new Promise<void>((res, rej) =>
      pack.entry({ name: `${prefix}/${path}`, type: "symlink", linkname: target, size: 0 }, (e) => (e ? rej(e) : res())),
    );
  }
  pack.finalize();
  await done;
  return new Uint8Array(gzipSync(Buffer.concat(chunks)));
}

class FakeGitHub implements GitHubApi {
  calls: string[] = [];
  /** Calls allowed before RateLimited is thrown. */
  limit = Infinity;
  /** Non-search calls allowed before RateLimited is thrown. */
  coreLimit = Infinity;
  coreCalls = 0;
  /** Called on each archive download, e.g. to move a test clock. */
  onArchive?: () => void;
  /** Every wait limit the crawler set, in order. */
  waitLimits: Array<number | undefined> = [];
  limitWaits(until: number | undefined): void {
    this.waitLimits.push(until);
  }
  /** Search results by query without its range: a repo and its file size (code) or creation day (repo search). */
  found = new Map<string, Array<{ repo: string; at: number }>>();
  constructor(public repos: Record<string, FakeRepo>) {}

  #call(what: string): void {
    if (this.calls.length >= this.limit) throw new RateLimited(new Date(0).toISOString());
    if (!what.startsWith("search ") && this.coreCalls++ >= this.coreLimit) throw new RateLimited(new Date(0).toISOString());
    this.calls.push(what);
  }

  #get(repo: string): FakeRepo | undefined {
    const key = Object.keys(this.repos).find((k) => k.toLowerCase() === repo.toLowerCase());
    return key ? this.repos[key] : undefined;
  }

  async headCommit(repo: string, etag?: string): Promise<HeadResult> {
    this.#call(`head ${repo}`);
    const r = this.#get(repo);
    if (!r || r.gone) return { status: "gone" };
    const tag = `"${r.commit}"`;
    return etag === tag ? { status: "unchanged" } : { status: "changed", commit: r.commit, etag: tag };
  }

  async repoMeta(repo: string): Promise<RepoMeta> {
    this.#call(`meta ${repo}`);
    const r = this.#get(repo)!;
    return { stars: 3, license: "MIT", pushedAt: DEFAULT_PUSHED, createdAt: "2025-01-01T00:00:00.000Z", fork: false, ...r.meta };
  }

  async archive(repo: string, commit: string, signal?: AbortSignal): Promise<Uint8Array> {
    this.#call(`archive ${repo}`);
    this.onArchive?.();
    const r = this.#get(repo)!;
    if (r.tooLarge) throw new ArchiveTooLarge(16);
    if (r.hang) {
      return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    }
    if (r.links) return buildTar(r.files, r.links, `${repo.replace("/", "-")}-${commit}`);
    const files = [
      ...Object.entries(r.files).map(([path, text]) => ({ path, bytes: enc.encode(text) })),
      ...Object.entries(r.binaries ?? {}).map(([path, bytes]) => ({ path, bytes })),
    ];
    return packFiles(files, `${repo.replace("/", "-")}-${commit}`);
  }

  async hasFile(repo: string, _commit: string, path: string): Promise<boolean> {
    this.#call(`file ${repo} ${path}`);
    const r = this.#get(repo)!;
    return path in r.files || path in (r.links ?? {});
  }

  async search(_kind: SearchKind, query: string, page: number): Promise<SearchPage> {
    this.#call(`search ${query} ${page}`);
    // The range is the last word: "size:lo..hi" or "created:YYYY-MM-DD..YYYY-MM-DD".
    const cut = query.lastIndexOf(" ");
    const [qualifier, range] = query.slice(cut + 1).split(":");
    const [a, b] = (range ?? "").split("..");
    if (cut < 0 || a === undefined || b === undefined) throw new Error(`search without a range: ${query}`);
    const [lo, hi] = qualifier === "size" ? [Number(a), Number(b)] : [dayOf(a), dayOf(b)];
    const all = (this.found.get(query.slice(0, cut)) ?? []).filter((e) => e.at >= lo && e.at <= hi);
    const items = all.slice((page - 1) * SEARCH_PAGE_SIZE, page * SEARCH_PAGE_SIZE);
    return { repos: [...new Set(items.map((e) => e.repo))], total: all.length };
  }

  callsUsed(): number {
    return this.calls.length;
  }
}

/** A fake that also answers the batched repo check, from the same repos. Its checks are not in `calls`. */
class RefreshingGitHub extends FakeGitHub {
  refreshes: string[][] = [];
  refreshLimit = Infinity;
  async refreshRepos(names: string[]): Promise<Map<string, RepoHead | null>> {
    if (this.refreshes.length >= this.refreshLimit) throw new RateLimited(new Date(0).toISOString());
    this.refreshes.push(names);
    const out = new Map<string, RepoHead | null>();
    for (const n of names) {
      const key = Object.keys(this.repos).find((k) => k.toLowerCase() === n.toLowerCase());
      const r = key ? this.repos[key] : undefined;
      out.set(
        n,
        !r || r.gone
          ? null
          : {
              head: r.commit,
              stars: r.meta?.stars ?? 3,
              pushedAt: r.meta?.pushedAt ?? DEFAULT_PUSHED,
              archived: r.meta?.archived ?? false,
              topics: r.meta?.topics ?? [],
            },
      );
    }
    return out;
  }
}

const pendingNames = async () => (await repo.pendingCandidates(CRAWL_RULES, 1000, new Date(clock + 30 * 86_400_000).toISOString(), 0)).map((c) => c.name);

/**
 * A fake MCP Registry (and OSV, for the advisory check). `malware` maps "npm/<name>" or
 * "pypi/<name>" to the MAL ids OSV reports; `urls` records every registry URL asked for.
 */
function mcpFetch(pages: Array<{ servers: unknown[]; next?: string }>, opts: { malware?: Record<string, string[]>; osvDown?: boolean; urls?: string[] } = {}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "api.osv.dev") {
      if (opts.osvDown) return new Response("down", { status: 503 });
      const { queries } = JSON.parse(String(init?.body)) as { queries: Array<{ package: { name: string; ecosystem: string } }> };
      const results = queries.map((q) => ({ vulns: (opts.malware?.[`${q.package.ecosystem.toLowerCase()}/${q.package.name}`] ?? []).map((id) => ({ id })) }));
      return new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });
    }
    opts.urls?.push(url.toString());
    const cursor = url.searchParams.get("cursor");
    const index = cursor ? Number(cursor) : 0;
    const page = pages[index] ?? { servers: [] };
    // Registry entries carry something to install unless a test says otherwise; one with neither is hidden (curation NO_INSTALL).
    const withInstall = page.servers.map((e) => {
      const srv = (e as { server?: Record<string, unknown> }).server;
      if (!srv || typeof srv !== "object" || "packages" in srv || "remotes" in srv) return e;
      return { ...(e as object), server: { ...srv, remotes: [{ type: "streamable-http", url: "https://mcp.example.com/mcp" }] } };
    });
    return new Response(JSON.stringify({ servers: withInstall, metadata: page.next ? { nextCursor: page.next } : {} }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

/** A registry entry whose GitHub repo the registry name proves: io.github.<owner>/<repo>. */
const mcpServer = (name: string, description = `${name} server`, extra: Record<string, unknown> = {}) => {
  const [owner, rest] = name.replace(/^io\.github\./, "").split("/");
  return { server: { name, description, repository: { url: `https://github.com/${owner}/${rest}` }, ...extra } };
};

/** Stores a repo as the batched check would have found it. */
async function checkedRepo(name: string, stars: number, extra: Partial<RepoHead> = {}, source: "mcp" | "seed" = "mcp"): Promise<void> {
  const at = new Date(clock).toISOString();
  await repo.addCandidates([name], source, at);
  await repo.recordRefresh(new Map([[name, { head: null, stars, pushedAt: DEFAULT_PUSHED, archived: false, ...extra }]]), at);
}

const skill = (name: string, description: string, body = "Body text.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

/** Assertions read through `repo` (full access); the crawl writes through `crawlRepo`, which on Postgres runs as index_crawler. */
let repo: IndexRepository;
let crawlRepo: IndexRepository;
let blobs: MemoryBlobStore;
let clock: number;

// The whole crawl suite runs against memory, and against Postgres when INDEX_TEST_DATABASE_URL is set.
const databaseUrl = process.env.INDEX_TEST_DATABASE_URL;
let pg: PostgresIndexRepository | undefined;
let crawlerClient: PoolClient | undefined;
const harnesses: Array<{ name: string; setup: () => Promise<{ repo: IndexRepository; crawlRepo: IndexRepository }> }> = [
  {
    name: "memory",
    setup: async () => {
      const m = new MemoryIndexRepository();
      return { repo: m, crawlRepo: m };
    },
  },
];
if (databaseUrl) {
  harnesses.push({
    name: "postgres",
    async setup() {
      pg ??= PostgresIndexRepository.fromConnectionString(databaseUrl);
      await applyMigrations(pg.pool);
      await pg.pool.query("TRUNCATE items, versions, scans, scan_queue, events, blocklist, crawl_state, flags, covers, candidates, sweep_slices RESTART IDENTITY CASCADE");
      await pg.pool.query("UPDATE event_counter SET n = 0");
      if (!crawlerClient) {
        crawlerClient = await pg.pool.connect();
        await crawlerClient.query("SET ROLE index_crawler");
      }
      return { repo: pg, crawlRepo: pg.onClient(crawlerClient) };
    },
  });
}
afterAll(async () => {
  crawlerClient?.release();
  await pg?.pool.end();
});

function deps(github: FakeGitHub, extra: Partial<CrawlDeps> = {}): CrawlDeps {
  return {
    repo: crawlRepo,
    github,
    blobs,
    fetch: mcpFetch([]),
    now: () => new Date(clock),
    deadlineMs: 3_600_000,
    seeds: Object.keys(github.repos),
    sweepQueries: [],
    ...extra,
  };
}

async function events() {
  return repo.eventsSince(0, 1000);
}

const PDF = { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs") };

describe.each(harnesses)("crawl ($name)", (harness) => {
  beforeEach(async () => {
    ({ repo, crawlRepo } = await harness.setup());
    blobs = new MemoryBlobStore();
    clock = Date.parse("2026-12-01T00:00:00.000Z");
  });

  it("copies a licensed repo's README picture, and removes it when the license changes", async () => {
    const png = await sharp(randomBytes(400 * 200 * 3), { raw: { width: 400, height: 200, channels: 3 } }).png().toBuffer();
    const files = { ...PDF, "skills/pdf/README.md": "![hero](hero.png)", LICENSE: "MIT License" };
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files, binaries: { "skills/pdf/hero.png": new Uint8Array(png) } } });
    const images = new MemoryImageStore();
    await crawl(deps(gh, { images }));
    const cover = (await repo.getItem("gh:o/a/skills/pdf"))?.cover;
    expect(cover).toMatchObject({ repo: "o/a", license: "MIT" });
    expect([...images.objects.keys()].sort()).toEqual([cover!.key, cover!.licenseKey].sort());

    gh.repos["o/a"] = { ...gh.repos["o/a"]!, commit: "c2", meta: { license: "GPL-3.0" } };
    clock += 2 * 3_600_000;
    await crawl(deps(gh, { images }));
    expect((await repo.getItem("gh:o/a/skills/pdf"))?.cover).toBeUndefined();
    expect(images.objects.size).toBe(0);
  });

  it("drops a picture hidden while a crawl was saving it", async () => {
    const png = await sharp(randomBytes(400 * 200 * 3), { raw: { width: 400, height: 200, channels: 3 } }).png().toBuffer();
    const files = { ...PDF, "skills/pdf/README.md": "![hero](hero.png)", LICENSE: "MIT License" };
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files, binaries: { "skills/pdf/hero.png": new Uint8Array(png) } } });
    const images = new MemoryImageStore();
    await crawl(deps(gh, { images }));
    await repo.putCrawlState({ key: "nocover:gh:o/a/skills/pdf", cursor: "1", updatedAt: new Date(clock).toISOString() });
    clock += 2 * 3_600_000;
    await crawl(deps(gh, { images }));
    expect((await repo.getItem("gh:o/a/skills/pdf"))?.cover).toBeUndefined();
    expect(images.objects.size).toBe(0);
  });

  it("copies no picture an operator has hidden", async () => {
    const png = await sharp(randomBytes(400 * 200 * 3), { raw: { width: 400, height: 200, channels: 3 } }).png().toBuffer();
    const files = { ...PDF, "skills/pdf/README.md": "![hero](hero.png)", LICENSE: "MIT License" };
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files, binaries: { "skills/pdf/hero.png": new Uint8Array(png) } } });
    const images = new MemoryImageStore();
    await repo.putCrawlState({ key: "nocover:gh:o/a/skills/pdf", cursor: "1", updatedAt: new Date(clock).toISOString() });
    await crawl(deps(gh, { images }));
    expect(images.objects.size).toBe(0);
  });

  it("paused flag stops before any call", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await repo.setFlag("crawlPaused", true);
    let fetched = 0;
    const report = await crawl(deps(gh, { fetch: (async () => (fetched++, new Response("{}"))) as typeof fetch }));
    expect(report.stoppedEarly).toBe("paused");
    expect(report.githubCalls).toBe(0);
    expect(gh.calls).toEqual([]);
    expect(fetched).toBe(0);
  });

  it("unchanged repo costs one call", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.calls = [];
    const report = await crawl(deps(gh));
    expect(gh.calls).toEqual(["head o/a"]);
    expect(report).toMatchObject({ reposChecked: 1, reposChanged: 0, versionsAdded: 0, githubCalls: 1 });
  });

  it("F-21: a repo read under older rules is fetched once more though its head has not moved", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    // What a crawl before this change left behind: the same state with no rules version.
    const state = (await repo.getCrawlState("repo:o/a"))!;
    const { rules: _, ...older } = JSON.parse(state.cursor!);
    await repo.putCrawlState({ ...state, cursor: JSON.stringify(older) });
    gh.calls = [];
    expect((await crawl(deps(gh))).reposChanged).toBe(1);
    expect((await crawl(deps(gh))).reposChanged).toBe(0);
  });

  it("dedupes repos case-insensitively", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh, { seeds: ["O/A", "o/a"] }));
    expect(gh.calls.filter((c) => c.startsWith("head"))).toHaveLength(1);
  });

  it("new item emits new-item and enqueues a scan with the archive in blobs", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ...PDF, "README.md": "repo readme" } } });
    const report = await crawl(deps(gh));
    const id = "gh:o/a/skills/pdf";
    const item = await repo.getItem(id);
    expect(item).toMatchObject({ id, kind: "skill", name: "pdf", description: "Reads PDFs", repo: "o/a", path: "skills/pdf", status: "active", license: "MIT", stars: 3 });
    expect(item!.sources).toEqual([id]);

    const bytes = enc.encode(PDF["skills/pdf/SKILL.md"]);
    const digest = skillDirectoryDigest([{ path: "SKILL.md", digest: fileDigest(bytes) }]);
    const v = await repo.latestVersion(id);
    expect(v).toMatchObject({ itemId: id, digest, installedDigest: digest, commit: "c1", files: 1 });

    expect(await events()).toEqual([expect.objectContaining({ type: "new-item", itemId: id, digest })]);

    const job = await repo.claimScan();
    expect(job).toEqual({ itemId: id, digest, archiveKey: `archives/${digest}.tgz`, attempts: 1 });
    const tgz = await blobs.get(job!.archiveKey);
    expect(tgz).not.toBeNull();
    const extracted = await extractArchive(tgz!, DEFAULT_CAPS);
    expect(extracted.ok && extracted.files.map((f) => f.path)).toEqual(["SKILL.md"]);
    expect(report).toMatchObject({ reposChecked: 1, reposChanged: 1, versionsAdded: 1 });
  });

  it("README-only change adds a version but no new-version event", async () => {
    const files = { ...PDF, "skills/pdf/README.md": "v1", "skills/pdf/.github/x.yml": "a" };
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files } });
    await crawl(deps(gh));
    const id = "gh:o/a/skills/pdf";
    const v1 = (await repo.latestVersion(id))!;

    gh.repos["o/a"] = { commit: "c2", files: { ...files, "skills/pdf/README.md": "v2", "skills/pdf/CHANGELOG.md": "new", "skills/pdf/.github/x.yml": "b" } };
    const report = await crawl(deps(gh));
    const v2 = (await repo.latestVersion(id))!;
    expect(v2.digest).not.toBe(v1.digest);
    expect(v2.installedDigest).toBe(v1.installedDigest);
    expect(v2).toMatchObject({ commit: "c2", files: 4 });
    expect(report.versionsAdded).toBe(1);
    expect((await events()).map((e) => e.type)).toEqual(["new-item"]);

    gh.repos["o/a"] = { commit: "c3", files: { ...files, "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "Changed.") } };
    await crawl(deps(gh));
    const v3 = (await repo.latestVersion(id))!;
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "new-version"]);
    expect((await events())[1]).toMatchObject({ itemId: id, digest: v3.digest });
  });

  it("identical tree in two repos is one item with two sources, with the older firstSeen primary", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    clock += 86_400_000;
    gh.repos["p/b"] = { commit: "d1", files: { "tools/pdf/SKILL.md": PDF["skills/pdf/SKILL.md"] }, meta: { topics: ["claude-skills"] } };
    await crawl(deps(gh, { seeds: ["p/b", "o/a"] }));

    expect(await repo.getItem("gh:p/b/tools/pdf")).toBeNull();
    const item = (await repo.getItem("gh:o/a/skills/pdf"))!;
    expect(item.sources).toEqual(["gh:o/a/skills/pdf", "gh:p/b/tools/pdf"]);
    expect(item.repo).toBe("o/a");
    expect(item.firstSeen).toBe("2026-12-01T00:00:00.000Z");
    expect((await events()).map((e) => e.type)).toEqual(["new-item"]);
  });

  it("fork with identical tree adds a source, not an item", async () => {
    const gh = new FakeGitHub({
      "o/a": { commit: "c1", files: PDF },
      "f/a": { commit: "c1", files: PDF, meta: { fork: true, parent: "o/a" } },
      "g/a": { commit: "c9", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs better") }, meta: { fork: true, parent: "o/a" } },
    });
    await crawl(deps(gh));
    expect(await repo.getItem("gh:f/a/skills/pdf")).toBeNull();
    expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toEqual(["gh:o/a/skills/pdf", "gh:f/a/skills/pdf"]);
    // A fork whose tree differs is its own item.
    expect(await repo.getItem("gh:g/a/skills/pdf")).toMatchObject({ status: "active", description: "Reads PDFs better" });
  });

  it("a source whose tree diverges leaves the shared item and becomes its own", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "f/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.repos["f/a"] = { commit: "c2", files: { "skills/pdf/SKILL.md": skill("pdf", "Forked") } };
    await crawl(deps(gh));
    expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toEqual(["gh:o/a/skills/pdf"]);
    expect(await repo.getItem("gh:f/a/skills/pdf")).toMatchObject({ description: "Forked", sources: ["gh:f/a/skills/pdf"] });
  });

  it("a primary going missing releases its copies, which become their own items", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "f/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.repos["o/a"].gone = true;
    gh.calls = [];
    await crawl(deps(gh, { seeds: ["f/a", "o/a"] }));
    expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "missing" });
    // f/a is unchanged, but its etag was cleared, so it is processed again (this run or the next).
    await crawl(deps(gh, { seeds: ["f/a", "o/a"] }));
    expect(gh.calls).toContain("archive f/a");
    expect(await repo.getItem("gh:f/a/skills/pdf")).toMatchObject({ status: "active", sources: ["gh:f/a/skills/pdf"] });
    expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toEqual(["gh:o/a/skills/pdf"]);
  });

  it("a primary's noindex does not delist its copies", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "f/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.repos["o/a"] = { commit: "c2", files: { ...PDF, ".harness-noindex": "" } };
    await crawl(deps(gh));
    await crawl(deps(gh));
    expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "delisted" });
    expect(await repo.getItem("gh:f/a/skills/pdf")).toMatchObject({ status: "active" });
    expect((await events()).filter((e) => e.type === "delisted").map((e) => e.itemId)).toEqual(["gh:o/a/skills/pdf"]);
  });

  it("stores install facts for a plugin listed by its own marketplace", async () => {
    // Different content per repo: an identical copy elsewhere is folded into the first one found.
    const files = (name: string) => ({
      ".claude-plugin/marketplace.json": JSON.stringify({ name, plugins: [{ name: "p", source: "./plugins/p" }] }),
      "plugins/p/.claude-plugin/plugin.json": "{}",
      "plugins/p/README.md": name,
    });
    const gh = new FakeGitHub({ "o/m": { commit: "m1", files: files("mk") }, "o/bad": { commit: "b1", files: files("bad name") } });
    await crawl(deps(gh, { seeds: ["o/m", "o/bad"] }));
    expect((await repo.getItem("gh:o/m/plugins/p"))!.install).toEqual({ kind: "plugin", marketplaceRepo: "o/m", marketplaceName: "mk", plugin: "p" });
    expect((await repo.getItem("gh:o/bad/plugins/p"))!.install).toBeUndefined();
  });

  it("stores an MCP server's usable remotes and packages", async () => {
    const fetch = mcpFetch([
      {
        servers: [
          {
            server: {
              name: "io.a/remote",
              description: "r",
              remotes: [{ type: "streamable-http", url: "https://mcp.a.io/mcp", headers: [{ name: "Authorization" }] }, { type: "sse", url: "http://insecure/" }],
              packages: [{ registryType: "npm", identifier: "@a/srv", version: "1.0.0", transport: { type: "stdio" }, environmentVariables: [{ name: "A_KEY", isRequired: true }] }],
            },
          },
          { server: { name: "io.a/none", description: "n", packages: [{ registryType: "oci", identifier: "ghcr.io/a/b:1" }] } },
        ],
      },
    ]);
    await crawl(deps(new FakeGitHub({}), { fetch }));
    expect((await repo.getItem("mcp:io.a/remote"))!.install).toEqual({
      kind: "mcp",
      remotes: [{ type: "streamable-http", url: "https://mcp.a.io/mcp", headers: true }],
      packages: [{ registryType: "npm", identifier: "@a/srv", version: "1.0.0", env: [{ name: "A_KEY", required: true }] }],
    });
    expect((await repo.getItem("mcp:io.a/none"))!.install).toBeUndefined();
    // What the registry lists is counted before validation drops the http remote and the oci package.
    const offers = Object.fromEntries((await repo.signalInputsAfter("", 100)).map((i) => [i.item.id, i.offers]));
    expect(offers["mcp:io.a/remote"]).toEqual({ remotes: 2, packages: 1 });
    expect(offers["mcp:io.a/none"]).toEqual({ remotes: 0, packages: 1 });
  });

  it("records the listing marketplace as a source", async () => {
    const market = JSON.stringify({ name: "m", plugins: [{ name: "q", source: { source: "github", repo: "p/q" } }] });
    const gh = new FakeGitHub({
      "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": market } },
      "p/q": { commit: "q1", files: { "SKILL.md": skill("q", "Q") } },
    });
    await crawl(deps(gh, { seeds: ["o/m"] }));
    expect((await repo.getItem("gh:p/q"))!.sources).toEqual(["gh:p/q", "listed-by:gh:o/m"]);

    // A second marketplace listing an already indexed, unchanged repo is applied on the next pass.
    gh.repos["r/n"] = { commit: "n1", files: { ".claude-plugin/marketplace.json": market } };
    await crawl(deps(gh, { seeds: ["o/m", "r/n"] }));
    expect((await repo.getItem("gh:p/q"))!.sources).toEqual(["gh:p/q", "listed-by:gh:o/m", "listed-by:gh:r/n"]);
  });

  it("a crash mid-write still emits each event and scans each version on the next run", async () => {
    const real = repo;
    const crashOn = (method: "addVersion" | "appendEvent" | "enqueueScan") => {
      let armed = true;
      return new Proxy(crawlRepo, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop === method && armed) {
            return async (...args: unknown[]) => {
              if ((args[0] as { type?: string }).type === "missing") return (value as Function).apply(target, args);
              armed = false;
              throw new Error("crash");
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    const id = "gh:o/a/skills/pdf";

    // Crash after the item row is written, before its version.
    expect((await crawl(deps(gh, { repo: crashOn("addVersion") }))).skipped["error:db"]).toBe(1);
    expect(await real.getItem(id)).not.toBeNull();
    await crawl(deps(gh));
    expect((await events()).map((e) => e.type)).toEqual(["new-item"]);
    expect(await real.latestVersion(id)).toMatchObject({ commit: "c1" });
    expect((await real.claimScan())?.itemId).toBe(id);

    // Crash after a changed version is written, before its new-version event.
    gh.repos["o/a"] = { commit: "c2", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "v2") } };
    expect((await crawl(deps(gh, { repo: crashOn("appendEvent") }))).skipped["error:db"]).toBe(1);
    expect(await real.latestVersion(id)).toMatchObject({ commit: "c2" });
    await crawl(deps(gh));
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "new-version"]);
    expect((await real.claimScan())?.itemId).toBe(id);

    // Crash while queueing the scan: no version may exist without a scan job.
    gh.repos["o/a"] = { commit: "c3", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "v3") } };
    expect((await crawl(deps(gh, { repo: crashOn("enqueueScan") }))).skipped["error:db"]).toBe(1);
    await crawl(deps(gh));
    const v3 = (await real.latestVersion(id))!;
    expect(v3).toMatchObject({ commit: "c3" });
    expect(await real.claimScan()).toMatchObject({ itemId: id, digest: v3.digest });
  });

  it("NUL and control characters in untrusted strings are stripped, and one bad repo never stalls the crawl", async () => {
    const market = JSON.stringify({
      name: "m",
      plugins: [{ name: "plu\u0000gin\u0007", description: "de\u0000sc\r\nline two\tok", source: "./plugins/p" }],
    });
    const gh = new FakeGitHub({
      "o/nul": {
        commit: "c1",
        files: {
          ".claude-plugin/marketplace.json": market,
          "plugins/p/.claude-plugin/plugin.json": "{}",
          "plugins/p/README.md": "read\u0000me\u0001 body",
          "skills/s/SKILL.md": '---\nname: "sk\\0ill"\ndescription: "a\\0b"\n---\nbo\u0000dy\n',
        },
      },
      "o/after": { commit: "c1", files: { "SKILL.md": skill("after", "After") } },
    });
    const fetch = mcpFetch([{ servers: [{ server: { name: "io.n/u\u0000l", description: "m\u0000cp" } }] }]);
    const report = await crawl(deps(gh, { fetch }));
    expect(report.skipped["error:db"]).toBeUndefined();
    expect(await repo.getItem("gh:o/nul/plugins/p")).toMatchObject({ name: "plugin", description: "desc\nline two\tok", excerpt: "readme body" });
    expect(await repo.getItem("gh:o/nul/skills/s")).toMatchObject({ name: "skill", description: "ab", excerpt: "body" });
    expect(await repo.getItem("gh:o/after")).not.toBeNull();
    expect(await repo.getItem("mcp:io.n/ul")).toMatchObject({ name: "io.n/ul", description: "mcp" });
  });

  it("a repo whose writes fail is counted and retried, and the crawl moves on", async () => {
    const real = repo;
    let failing = true;
    const flaky = new Proxy(crawlRepo, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop === "upsertItem") {
          return async (item: { id: string }) => {
            if (failing && item.id.startsWith("gh:o/bad")) throw new Error("22021");
            return (value as Function).call(target, item);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const gh = new FakeGitHub({
      "o/bad": { commit: "c1", files: { "skills/pdf/SKILL.md": skill("pdf", "Other") } },
      "o/good": { commit: "c1", files: PDF },
    });
    const report = await crawl(deps(gh, { repo: flaky }));
    expect(report.stoppedEarly).toBeUndefined();
    expect(report.skipped["error:db"]).toBe(1);
    expect(await real.getItem("gh:o/good/skills/pdf")).not.toBeNull();
    // The failed repo's etag was not advanced: the next run fetches it again.
    failing = false;
    gh.calls = [];
    await crawl(deps(gh, { repo: flaky }));
    expect(gh.calls).toContain("archive o/bad");
    expect(await real.getItem("gh:o/bad/skills/pdf")).not.toBeNull();

    // The same holds for MCP Registry entries.
    failing = true;
    const fetch = mcpFetch([{ servers: [{ server: { name: "io.a/one", description: "1" } }, { server: { name: "io.a/two", description: "2" } }] }]);
    const flakyMcp = new Proxy(crawlRepo, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop === "upsertItem") {
          return async (item: { id: string }) => {
            if (failing && item.id === "mcp:io.a/one") throw new Error("22021");
            return (value as Function).call(target, item);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const mcpReport = await crawl(deps(new FakeGitHub({}), { repo: flakyMcp, fetch }));
    expect(mcpReport.skipped["error:db"]).toBe(1);
    expect(await real.getItem("mcp:io.a/two")).not.toBeNull();
  });

  it("indexes paths with spaces and Unicode; an id over 500 characters is not stored", async () => {
    const longDir = ["a", "b", "c"].map((c) => c.repeat(170)).join("/");
    const gh = new FakeGitHub({
      "o/a": {
        commit: "c1",
        files: {
          "skills/My Tool/SKILL.md": skill("my-tool", "Spaced"),
          "skills/工具/SKILL.md": skill("gongju", "Unicode"),
          [`${longDir}/SKILL.md`]: skill("long", "Long"),
        },
      },
    });
    await crawl(deps(gh));
    expect(await repo.latestVersion("gh:o/a/skills/My Tool")).toMatchObject({ commit: "c1" });
    expect(await repo.latestVersion("gh:o/a/skills/工具")).toMatchObject({ commit: "c1" });
    const longId = `gh:o/a/${longDir}`;
    expect(longId.length).toBeGreaterThan(500);
    expect(await repo.getItem(longId)).toBeNull();
    expect(await repo.latestVersion(longId)).toBeNull();
  });

  it("stores no row for a path holding a bidi control, and counts it", async () => {
    const spoof = "skills/\u202Etxt.exe";
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ...PDF, [`${spoof}/SKILL.md`]: skill("spoof", "Spoof") } } });
    const report = await crawl(deps(gh));
    expect(report.skipped["unsupported-path"]).toBe(1);
    expect(await repo.getItem(`gh:o/a/${spoof}`)).toBeNull();
    expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "active" });
  });

  it("stores no row for an MCP name that is not a valid item id", async () => {
    const fetch = mcpFetch([{ servers: [{ server: { name: "io.a/../x", description: "bad" } }, { server: { name: "io.a/ok", description: "ok" } }] }]);
    const report = await crawl(deps(new FakeGitHub({}), { fetch }));
    expect(report.skipped["unsupported-id"]).toBe(1);
    expect(await repo.getItem("mcp:io.a/../x")).toBeNull();
    expect(await repo.getItem("mcp:io.a/ok")).not.toBeNull();
  });

  it("noindex delists with an event", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.repos["o/a"] = { commit: "c2", files: { ...PDF, ".harness-noindex": "" } };
    await crawl(deps(gh));
    const id = "gh:o/a/skills/pdf";
    expect(await repo.getItem(id)).toMatchObject({ status: "delisted", delistReason: "noindex" });
    expect((await events()).map((e) => [e.type, e.reason])).toEqual([["new-item", undefined], ["delisted", "noindex"]]);
    // No new version is recorded for an opted-out commit.
    expect((await repo.latestVersion(id))!.commit).toBe("c1");

    gh.repos["o/a"] = { commit: "c3", files: { ...PDF, ".harness-noindex": "x" } };
    await crawl(deps(gh));
    expect(await events()).toHaveLength(2);
  });

  it("a repo with noindex from the start creates nothing", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ...PDF, ".harness-noindex": "" } } });
    await crawl(deps(gh));
    expect(await repo.getItem("gh:o/a/skills/pdf")).toBeNull();
    expect(await events()).toEqual([]);
  });

  it("gone repo marks items missing, keeps versions, one missing event", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    const id = "gh:o/a/skills/pdf";
    const v = await repo.latestVersion(id);
    gh.repos["o/a"].gone = true;
    await crawl(deps(gh));
    clock += 7 * 3600_000; // a failed walk puts the repo off for a while
    await crawl(deps(gh));
    expect(await repo.getItem(id)).toMatchObject({ status: "missing" });
    expect(await repo.latestVersion(id)).toEqual(v);
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "missing"]);

    // Coming back revives the item without a new-item event.
    gh.repos["o/a"] = { commit: "c1", files: PDF };
    clock += 13 * 3600_000;
    await crawl(deps(gh));
    expect(await repo.getItem(id)).toMatchObject({ status: "active" });
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "missing"]);
  });

  it("an item removed from a changed repo is marked missing", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV") } } });
    await crawl(deps(gh));
    gh.repos["o/a"] = { commit: "c2", files: PDF };
    await crawl(deps(gh));
    expect(await repo.getItem("gh:o/a/skills/csv")).toMatchObject({ status: "missing" });
    expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "active" });
  });

  it("rate limit mid-crawl saves cursor and writes no partial version", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "o/b": { commit: "b1", files: { "SKILL.md": skill("b", "B") } } });
    gh.limit = 4; // head, meta, archive for o/a; head for o/b; meta for o/b throws
    const report = await crawl(deps(gh));
    expect(report.stoppedEarly).toBe("rate-limit");
    expect(await repo.getItem("gh:o/a/skills/pdf")).not.toBeNull();
    expect(await repo.getItem("gh:o/b")).toBeNull();
    expect(await repo.latestVersion("gh:o/b")).toBeNull();
    expect((await events()).map((e) => e.itemId)).toEqual(["gh:o/a/skills/pdf"]);

    gh.limit = Infinity;
    gh.calls = [];
    const next = await crawl(deps(gh));
    expect(next.stoppedEarly).toBeUndefined();
    // The repo not reached comes first: it was walked least recently.
    expect(gh.calls[0]).toBe("head o/b");
    expect(await repo.getItem("gh:o/b")).toMatchObject({ name: "b" });
  });

  it("rate limit still runs the MCP registry, which uses no GitHub budget", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    gh.limit = 0;
    const report = await crawl(deps(gh, { fetch: mcpFetch([{ servers: [{ server: { name: "io.x/y", description: "Y" } }] }]) }));
    expect(report.stoppedEarly).toBe("rate-limit");
    expect(report.githubCalls).toBe(0);
    expect(await repo.getItem("mcp:io.x/y")).toMatchObject({ kind: "mcp-server" });
  });

  it("MCP-SHARE: the MCP registry is read in a run whose walk uses all its share", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "o/b": { commit: "b1", files: { "SKILL.md": skill("b", "B") } } });
    // One archive takes 950 s of a 1,000 s run: the walk's share is over, the run is not.
    gh.onArchive = () => (clock += 950_000);
    const fetch = mcpFetch([{ servers: [{ server: { name: "io.a/one", description: "1" } }] }]);
    const report = await crawl(deps(gh, { deadlineMs: 1_000_000, fetch }));
    expect(report.stoppedEarly).toBe("deadline");
    expect(gh.calls.some((c) => c.includes("o/b"))).toBe(false);
    expect(await repo.getItem("mcp:io.a/one")).not.toBeNull();
  });

  it("MCP-SHARE: a failed registry step fails the run after its repos are walked", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    const failing = new Proxy(crawlRepo, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (prop === "putCrawlState") return async (s: { key: string }) => { if (s.key === "mcp:ids") throw new Error("registry write"); return (value as Function).call(target, s); };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(crawl(deps(gh, { repo: failing }))).rejects.toThrow("registry write");
    expect(gh.calls).toContain("archive o/a");
    expect((await repo.getCrawlState("repo:o/a"))?.etag).toBeDefined();
  });

  it("MCP-SHARE: the MCP registry is read while the sweep waits for a search", async () => {
    const gh = new FakeGitHub({});
    const search = gh.search.bind(gh);
    let waited = 0;
    gh.search = async (...a) => {
      for (; !(await repo.getItem("mcp:io.a/one")) && waited < 500; waited++) await new Promise((r) => setTimeout(r, 1));
      return search(...a);
    };
    const fetch = mcpFetch([{ servers: [{ server: { name: "io.a/one", description: "1" } }] }]);
    await crawl(deps(gh, { fetch, sweepQueries: [{ kind: "repo", q: "topic:x" }] }));
    expect(waited).toBeLessThan(500);
    expect(gh.calls.some((c) => c.startsWith("search "))).toBe(true);
  });

  it("MCP-SHARE: the MCP registry stops at the end of its share between entries and marks nothing missing", async () => {
    const entries = (names: string[], tag = "") => names.map((n) => ({ server: { name: `io.a/${n}`, description: `${n}${tag}` } }));
    await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch([{ servers: entries(["one", "two", "three", "gone"]) }]) }));
    expect(await repo.getItem("mcp:io.a/gone")).toMatchObject({ status: "active" });
    // Second run: every stored entry moves the clock 150 s of its 250 s, and "gone" left the registry.
    const ticking = new Proxy(crawlRepo, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop === "upsertItem") {
          return async (item: unknown) => {
            const out = await (value as Function).call(target, item);
            clock += 150_000;
            return out;
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const fetch = mcpFetch([{ servers: entries(["one", "two", "three"], " changed") }]);
    const report = await crawl(deps(new FakeGitHub({}), { repo: ticking, fetch, deadlineMs: 1_000_000 }));
    expect(report.stoppedEarly).toBe("deadline");
    expect((await repo.getItem("mcp:io.a/two"))!.description).toBe("two changed");
    // The step stopped before "three", and a stopped one marks no entry missing, "gone" included.
    expect((await repo.getItem("mcp:io.a/three"))!.description).toBe("three");
    expect(await repo.getItem("mcp:io.a/gone")).toMatchObject({ status: "active" });
  });

  it("deadline stops the crawl and saves the position", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "o/b": { commit: "b1", files: { "SKILL.md": skill("b", "B") } } });
    const start = clock;
    gh.onArchive = () => (clock += 1600);
    const report = await crawl(deps(gh, { deadlineMs: 1500 }));
    expect(report.stoppedEarly).toBe("deadline");
    expect(gh.calls).toContain("archive o/a");
    expect(gh.calls.some((c) => c.includes("o/b"))).toBe(false);
    expect(clock).toBeGreaterThan(start);
    gh.onArchive = undefined;
    gh.calls = [];
    await crawl(deps(gh));
    expect(gh.calls[0]).toBe("head o/b");
  });

  it("cap breach records skipped with the cap name", async () => {
    const gh = new FakeGitHub({
      "o/a": { commit: "c1", files: PDF },
      "o/big": { commit: "x1", files: {}, tooLarge: true },
    });
    const first = await crawl(deps(gh));
    expect(first.skipped).toEqual({ "cap:archive": 1 });
    expect(await repo.getItem("gh:o/big")).toBeNull();
    const id = "gh:o/a/skills/pdf";
    const good = (await repo.latestVersion(id))!;

    gh.repos["o/a"] = { commit: "c2", files: { ...PDF, "skills/pdf/a.md": "a", "skills/pdf/b.md": "b" } };
    gh.repos["o/z"] = { commit: "z1", files: { "SKILL.md": skill("z", "Z") } };
    const report = await crawl(deps(gh, { caps: { ...DEFAULT_CAPS, maxFiles: 2 } }));
    // No version for the breached commit; the reason is on the item.
    expect(await repo.latestVersion(id)).toEqual(good);
    expect((await repo.getItem(id))!.lastSkip).toEqual({ reason: "cap:maxFiles", commit: "c2", at: expect.any(String) });
    expect(report).toMatchObject({ versionsAdded: 1, skipped: { "cap:maxFiles": 1 } });
    // The crawl continued past the breach.
    expect(await repo.getItem("gh:o/z")).not.toBeNull();
    // No scan or event for a skipped commit.
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "new-item"]);
    expect((await repo.claimScan())!.itemId).toBe(id);
    expect((await repo.claimScan())!.itemId).toBe("gh:o/z");
    expect(await repo.claimScan()).toBeNull();

    // The next good commit compares against the last good version, not the skip.
    gh.repos["o/a"] = { commit: "c3", files: { ...PDF, "skills/pdf/README.md": "docs" } };
    await crawl(deps(gh));
    const after = (await repo.latestVersion(id))!;
    expect(after).toMatchObject({ commit: "c3", installedDigest: good.installedDigest });
    // A good crawl clears the skip.
    expect((await repo.getItem(id))!.lastSkip).toBeUndefined();
    expect((await events()).map((e) => e.type)).toEqual(["new-item", "new-item"]);
  });

  it("per-item wall-clock breach records cap:timeout and continues", async () => {
    const gh = new FakeGitHub({
      "o/a": { commit: "c1", files: PDF },
      "o/z": { commit: "z1", files: { "SKILL.md": skill("z", "Z") } },
    });
    await crawl(deps(gh));
    gh.repos["o/a"] = { commit: "c2", files: PDF, hang: true };
    gh.repos["o/z"] = { commit: "z2", files: { "SKILL.md": skill("z", "Z2") } };
    const report = await crawl(deps(gh, { itemTimeoutMs: 30 }));
    expect(report.skipped["cap:timeout"]).toBe(1);
    // Nothing durable for a transient breach.
    const good = (await repo.latestVersion("gh:o/a/skills/pdf"))!;
    expect(good).toMatchObject({ commit: "c1" });
    expect((await repo.getItem("gh:o/a/skills/pdf"))!.lastSkip).toBeUndefined();
    expect(await repo.getItem("gh:o/z")).toMatchObject({ description: "Z2" });

    // A timeout keeps the old etag: a later run retries the same commit.
    gh.repos["o/a"] = { commit: "c2", files: PDF };
    clock += 7 * 3600_000;
    gh.calls = [];
    await crawl(deps(gh));
    expect(gh.calls).toContain("archive o/a");
    // Unchanged digest: latest is still the good version.
    expect(await repo.latestVersion("gh:o/a/skills/pdf")).toEqual(good);
  });

  it("per-item caps apply per item: a deep file in an unrelated folder skips nothing", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    gh.repos["o/a"] = {
      commit: "c2",
      files: { ...PDF, "skills/pdf/README.md": "docs", "deep/1/2/3/4/x": "x", "skills/deep/SKILL.md": skill("deep", "D"), "skills/deep/a/b/c/x": "x" },
    };
    await crawl(deps(gh, { caps: { ...DEFAULT_CAPS, maxDepth: 3 } }));
    // The item under the cap gets a new version; only the item that breaks the cap is skipped.
    expect(await repo.latestVersion("gh:o/a/skills/pdf")).toMatchObject({ commit: "c2" });
    expect((await repo.getItem("gh:o/a/skills/pdf"))!.lastSkip).toBeUndefined();
    const deep = (await repo.getItem("gh:o/a/skills/deep"))!;
    expect(deep.lastSkip).toMatchObject({ reason: "cap:maxDepth", commit: "c2" });
    expect(await repo.latestVersion("gh:o/a/skills/deep")).toBeNull();
    expect((await events()).map((e) => e.itemId)).toEqual(["gh:o/a/skills/pdf"]);

    // Once under the cap, its first version raises new-item.
    gh.repos["o/a"] = { commit: "c3", files: { ...PDF, "skills/deep/SKILL.md": skill("deep", "D") } };
    await crawl(deps(gh, { caps: { ...DEFAULT_CAPS, maxDepth: 3 } }));
    expect((await repo.getItem("gh:o/a/skills/deep"))!.lastSkip).toBeUndefined();
    expect((await events()).map((e) => [e.type, e.itemId])).toEqual([["new-item", "gh:o/a/skills/pdf"], ["new-item", "gh:o/a/skills/deep"]]);
  });

  it("a symlink in one item's folder leaves the other items indexed", async () => {
    const gh = new FakeGitHub({
      "o/a": {
        commit: "c1",
        files: { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV") },
        links: { "skills/csv/creds": "/etc/passwd", "docs/link": "../README.md" },
      },
    });
    await crawl(deps(gh));
    expect(await repo.latestVersion("gh:o/a/skills/pdf")).toMatchObject({ commit: "c1" });
    expect((await repo.getItem("gh:o/a/skills/csv"))!.lastSkip).toMatchObject({ reason: "symlink: creds" });
    expect(await repo.latestVersion("gh:o/a/skills/csv")).toBeNull();
  });

  it("an over-cap repo with .harness-noindex is still delisted", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
    await crawl(deps(gh));
    const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`skills/pdf/f${i}.md`, "x"]));
    gh.repos["o/a"] = { commit: "c2", files: { ...PDF, ...many, ".harness-noindex": "" } };
    await crawl(deps(gh));
    expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "noindex" });

    // A marker that is a link (or too large to keep) still opts out.
    gh.repos["o/l"] = { commit: "l1", files: PDF };
    await crawl(deps(gh));
    gh.repos["o/l"] = { commit: "l2", files: PDF, links: { ".harness-noindex": "x" } };
    await crawl(deps(gh));
    expect(await repo.getItem("gh:o/l/skills/pdf")).toMatchObject({ status: "delisted" });
  });

  it("a repo shaped like the seeds (1,400+ files, a 4 MiB file, 12 MB) still yields its items", async () => {
    const files: Record<string, string> = { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV"), "assets/demo.gif": "g".repeat(4 * 1024 * 1024) };
    for (let i = 0; i < 1450; i++) files[`docs/page${i}.md`] = "p".repeat(5600);
    const gh = new FakeGitHub({ "o/seed": { commit: "c1", files } });
    const report = await crawl(deps(gh));
    expect(report.skipped).toEqual({});
    expect(await repo.latestVersion("gh:o/seed/skills/pdf")).toMatchObject({ commit: "c1" });
    expect(await repo.latestVersion("gh:o/seed/skills/csv")).toMatchObject({ commit: "c1" });
  });

  it("a new repo over a repo-level bound leaves a durable skip record", async () => {
    const gh = new FakeGitHub({ "o/huge": { commit: "h1", files: { ...PDF, "a/b.md": "x", "a/c.md": "y" } } });
    const report = await crawl(deps(gh, { repoBounds: { ...DEFAULT_REPO_BOUNDS, maxFiles: 2 } }));
    expect(report.skipped).toEqual({ "cap:repoFiles": 1 });
    expect(await repo.getItem("gh:o/huge/skills/pdf")).toBeNull();
    const rec = JSON.parse((await repo.getCrawlState("repo-skip:o/huge"))!.cursor!);
    expect(rec).toMatchObject({ reason: "cap:repoFiles", commit: "h1" });

    // A later good commit clears it.
    gh.repos["o/huge"] = { commit: "h2", files: PDF };
    await crawl(deps(gh));
    expect((await repo.getCrawlState("repo-skip:o/huge"))?.cursor).toBeUndefined();
    expect(await repo.getItem("gh:o/huge/skills/pdf")).not.toBeNull();
  });

  describe("npm packages of MCP servers", () => {
    const ID = "mcp:io.github.a/one";
    /** One registry entry and an npm registry holding `published` versions, each a folder of files. */
    async function world(version: string | undefined, published: Record<string, Record<string, string>>, over: { integrity?: string; status?: number; asked?: string[]; packages?: unknown[]; remotes?: unknown[] } = {}): Promise<Partial<CrawlDeps>> {
      const packages = over.packages ?? [{ registryType: "npm", identifier: "@a/one", ...(version ? { version } : {}), transport: { type: "stdio" } }];
      const registry = mcpFetch([{ servers: [{ server: { name: "io.github.a/one", description: "One", packages, ...(over.remotes ? { remotes: over.remotes } : {}) } }] }]);
      const tgz = new Map<string, Uint8Array>();
      for (const [v, files] of Object.entries(published)) {
        const all = { "package.json": JSON.stringify({ name: "@a/one", version: v }), ...files };
        tgz.set(v, await packFiles(Object.entries(all).map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) })), "package"));
      }
      return {
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (!url.startsWith("https://registry.npmjs.org/")) return registry(input, init);
          over.asked?.push(url);
          if (over.status) return new Response("no", { status: over.status });
          const v = url.endsWith(".tgz") ? url.slice(url.lastIndexOf("one-") + 4, -4) : url.slice(url.lastIndexOf("/") + 1);
          const bytes = tgz.get(v === "latest" ? [...tgz.keys()].at(-1)! : v);
          if (!bytes) return new Response("{}", { status: 404 });
          if (url.endsWith(".tgz")) return new Response(Buffer.from(bytes));
          const integrity = over.integrity ?? `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
          return Response.json({ name: "@a/one", version: v === "latest" ? [...tgz.keys()].at(-1) : v, dist: { tarball: `https://registry.npmjs.org/@a/one/-/one-${v}.tgz`, integrity } });
        }) as typeof fetch,
      };
    }
    const run = async (extra: Partial<CrawlDeps>) => {
      const report = await crawl(deps(new FakeGitHub({}), extra));
      clock += 3_600_000;
      return report;
    };
    const scanned = async () => {
      await runScanJob({ repo, blobs, maxJobs: 10 });
      return (await repo.currentScanSummaries([ID]))[0]?.status;
    };
    const BAD = { "index.js": "const t = process.env.TOKEN;\n" };

    it("has time of its own when the registry walk uses all it gets", async () => {
      const w = await world("1.0.0", { "1.0.0": BAD });
      const pages = mcpFetch([1, 2, 3, 4].map((n) => ({ servers: [{ server: { name: `io.github.a/${n}`, description: "x" } }], next: String(n) })));
      await run(w);
      await repo.upsertItem({ ...(await repo.getItem(ID))!, lastSkip: { reason: "pkg:changed", at: new Date(clock).toISOString() } });
      clock += 30 * 86_400_000;
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).startsWith("https://registry.npmjs.org/")) return w.fetch!(input, init);
        clock += 450_000;
        return pages(input, init);
      }) as typeof globalThis.fetch;
      const report = await run({ fetch, deadlineMs: 1_000_000 });
      expect(report.stoppedEarly).toBe("deadline");
      expect((await repo.getItem(ID))!.lastSkip).toBeUndefined();
    });

    it("stores the published files for the scan job once, without an event", async () => {
      const asked: string[] = [];
      const report = await run(await world("1.0.0", { "1.0.0": { "index.js": "export {};" } }, { asked }));
      expect(report.mcpPackages).toBe(1);
      expect(asked).toEqual(["https://registry.npmjs.org/%40a%2Fone/1.0.0", "https://registry.npmjs.org/@a/one/-/one-1.0.0.tgz"]);
      expect(await scanned()).toBeDefined();
      expect((await events()).filter((e) => e.type === "new-version")).toEqual([]);
      expect((await run(await world("1.0.0", { "1.0.0": {} }, { asked }))).mcpPackages).toBe(0);
      expect(asked).toHaveLength(2);
    });

    it("never shows a scan of another version: after an update, a failed download, or a return to an old version", async () => {
      await run(await world("1.0.0", { "1.0.0": BAD }));
      await scanned();
      const first = await repo.currentDigest(ID);
      expect(first).not.toBeNull();

      await run(await world("2.0.0", {}, { status: 503 }));
      expect(await repo.currentDigest(ID)).toBeNull();
      expect(await repo.currentScanSummaries([ID])).toEqual([]);
      const both = { "1.0.0": BAD, "2.0.0": { "index.js": "export {};" } };
      // A failed one waits a day.
      expect((await run(await world("2.0.0", both))).mcpPackages).toBe(0);
      clock += 86_400_000;
      expect((await run(await world("2.0.0", both))).mcpPackages).toBe(1);
      const second = await repo.currentDigest(ID);
      expect(second).not.toBe(first);

      await run(await world("1.0.0", both));
      expect(await repo.currentDigest(ID)).toBe(first);
      await run(await world("2.0.0", both));
      expect(await repo.currentDigest(ID)).toBe(second);

      await run(await world(undefined, both));
      expect(await repo.currentDigest(ID)).toBeNull();
    });

    it("records why a package is not read, and does not ask again", async () => {
      const cases: Array<[string, Partial<CrawlDeps>]> = [
        ["pkg:missing", await world("9.9.9", {})],
        ["pkg:hash", await world("1.0.1", { "1.0.1": {} }, { integrity: `sha512-${"A".repeat(86)}==` })],
        ["pkg:hash", await world("1.0.2", { "1.0.2": {} }, { integrity: "sha1-abc" })],
      ];
      for (const [reason, extra] of cases) {
        expect((await run(extra)).mcpPackages).toBe(0);
        expect((await repo.getItem(ID))?.lastSkip?.reason).toBe(reason);
        expect((await repo.mcpPackagesToRead(10, "9999")).length).toBe(0);
      }
      expect(await repo.latestVersion(ID)).toBeNull();
    });

    it("leaves a server alone that was unlisted while its package downloaded", async () => {
      for (const extra of [await world("1.0.0", { "1.0.0": {} }), await world("1.0.1", {})]) {
        const inner = extra.fetch!;
        const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          if (String(input).startsWith("https://registry.npmjs.org/")) await delist(repo, ID, "admin: bad", new Date(clock).toISOString());
          return inner(input, init);
        }) as typeof globalThis.fetch;
        expect((await run({ fetch })).mcpPackages).toBe(0);
        expect(await repo.getItem(ID)).toMatchObject({ status: "delisted", delistReason: "admin: bad" });
        const back = (await repo.getItem(ID))!;
        await repo.upsertItem({ ...back, status: "active", delistReason: undefined });
      }
    });

    it("asks npm nothing for a server with no npm package at a fixed version", async () => {
      const asked: string[] = [];
      for (const pkg of [{ registryType: "npm", identifier: "@a/one" }, { registryType: "npm", identifier: "@a/one", version: "latest" }, { registryType: "pypi", identifier: "one", version: "1.0.0" }]) {
        // A fixed npm version further down is not what the install command runs.
        const packages = [pkg, { registryType: "npm", identifier: "@a/one", version: "1.0.0" }].map((p) => ({ ...p, transport: { type: "stdio" } }));
        await run(await world(undefined, { "1.0.0": {} }, { asked, packages }));
      }
      const url = { type: "streamable-http", url: "https://one.example.com/mcp" };
      await run(await world("1.0.0", { "1.0.0": {} }, { asked, remotes: [url] }));
      expect(asked).toEqual([]);
    });
  });

  describe("a repo too large to hold at once", () => {
    const filler = "x".repeat(3000);
    const bounds = { ...DEFAULT_REPO_BOUNDS, keepTotalBytes: 4000 };
    const big = () => ({
      "skills/a/SKILL.md": skill("a", "A skill", "Body A."),
      "skills/a/run.sh": "echo a",
      "docs/one.txt": filler,
      "docs/two.txt": filler,
    });

    it("versions its items exactly as a whole read would", async () => {
      const gh = new FakeGitHub({ "o/big": { commit: "c1", files: big() } });
      const report = await crawl(deps(gh, { repoBounds: bounds }));
      expect(report.skipped).toEqual({});
      const files = [
        { path: "SKILL.md", digest: fileDigest(enc.encode(big()["skills/a/SKILL.md"])) },
        { path: "run.sh", digest: fileDigest(enc.encode("echo a")) },
      ];
      expect(await repo.latestVersion("gh:o/big/skills/a")).toMatchObject({ commit: "c1", digest: skillDirectoryDigest(files), files: 2 });
    });

    it("reads every item's files before any picture", async () => {
      const images = new MemoryImageStore();
      const pictured = { ...big(), LICENSE: "MIT", "skills/a/README.md": "![x](shot.png)", "skills/z/SKILL.md": skill("z", "Z", "z".repeat(2000)) };
      const gh = new FakeGitHub({ "o/big": { commit: "c1", files: pictured, binaries: { "skills/a/shot.png": new Uint8Array(9000) } } });
      await crawl(deps(gh, { images, repoBounds: { ...bounds, keepTotalBytes: 11_000 }, caps: { ...DEFAULT_CAPS, maxTotalBytes: 20_000 } }));
      expect(await repo.latestVersion("gh:o/big/skills/z")).toMatchObject({ commit: "c1" });
    });

    it("skips, and does not version, an item whose files do not fit; the others still update", async () => {
      const files = { ...big(), "skills/b/SKILL.md": skill("b", "B skill", "Body B."), "skills/b/data.txt": "y".repeat(5000) };
      const gh = new FakeGitHub({ "o/big": { commit: "c1", files } });
      const report = await crawl(deps(gh, { repoBounds: bounds }));
      expect(report.skipped).toEqual({ "cap:repoKeptBytes": 1 });
      expect(await repo.latestVersion("gh:o/big/skills/a")).toMatchObject({ commit: "c1" });
      expect(await repo.latestVersion("gh:o/big/skills/b")).toBeNull();
      expect(await repo.getItem("gh:o/big/skills/b")).toMatchObject({ lastSkip: { reason: "cap:repoKeptBytes" } });
    });

    it("reads small items before a large one whose path sorts first", async () => {
      const files = { ...big(), "skills/a/data.txt": "y".repeat(3500), "skills/b/SKILL.md": skill("b", "B", "Body B."), "skills/b/run.sh": "z".repeat(600) };
      const gh = new FakeGitHub({ "o/big": { commit: "c1", files } });
      await crawl(deps(gh, { repoBounds: bounds }));
      expect(await repo.latestVersion("gh:o/big/skills/b")).toMatchObject({ commit: "c1" });
      expect(await repo.getItem("gh:o/big/skills/a")).toMatchObject({ lastSkip: { reason: "cap:repoKeptBytes" } });
    });

    it("reports the item cap, not the read limit, for an item over its own cap", async () => {
      const gh = new FakeGitHub({ "o/big": { commit: "c1", files: { ...big(), "skills/a/data.txt": filler } } });
      const report = await crawl(deps(gh, { repoBounds: bounds, caps: { ...DEFAULT_CAPS, maxTotalBytes: 2000 } }));
      expect(report.skipped).toEqual({ "cap:maxTotalBytes": 1 });
      expect(await repo.latestVersion("gh:o/big/skills/a")).toBeNull();
    });

    it("keeps a marketplace plugin over its cap listed, though none of its files are manifests", async () => {
      const market = JSON.stringify({ name: "m", plugins: [{ name: "p", source: "./plug" }] });
      const files = { ".claude-plugin/marketplace.json": market, "plug/a.txt": filler, "plug/b.txt": filler };
      const gh = new FakeGitHub({ "o/mk": { commit: "c1", files } });
      const report = await crawl(deps(gh, { repoBounds: bounds, caps: { ...DEFAULT_CAPS, maxTotalBytes: 2000 } }));
      expect(report.skipped).toEqual({ "cap:maxTotalBytes": 1 });
      expect(await repo.getItem("gh:o/mk/plug")).toMatchObject({ status: "active", lastSkip: { reason: "cap:maxTotalBytes" } });
    });
  });

  it("versions a whole-repo plugin of 1,200 files with a 2 MiB picture", async () => {
    const files: Record<string, string> = { ".claude-plugin/plugin.json": JSON.stringify({ name: "p" }), "demo.gif": "g".repeat(2 * 1024 * 1024) };
    for (let i = 0; i < 1200; i++) files[`docs/${i}.md`] = "x";
    const report = await crawl(deps(new FakeGitHub({ "o/plug": { commit: "c1", files } })));
    expect(report.skipped).toEqual({});
    expect(await repo.latestVersion("gh:o/plug")).toMatchObject({ commit: "c1", files: 1202 });
  });

  it("keeps the CLI's smaller limits for a skill", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ...PDF, "skills/pdf/big.txt": "x".repeat(1024 * 1024 + 1) } } });
    const report = await crawl(deps(gh));
    expect(report.skipped).toEqual({ "cap:maxFileBytes": 1 });
    expect(await repo.latestVersion("gh:o/a/skills/pdf")).toBeNull();
  });

  it("walks repos with a plugin skipped for size in turn with the other repos", async () => {
    const plugin = (name: string) => ({ ".claude-plugin/plugin.json": JSON.stringify({ name, description: "d" }), "a.md": "a", "b.md": "b" });
    const big = ["big/a", "big/b", "big/c"];
    const gh = new FakeGitHub(Object.fromEntries(big.map((n) => [n, { commit: "c1", files: plugin(n.slice(4)) }])));
    await crawl(deps(gh, { seeds: big, caps: { ...DEFAULT_CAPS, maxFiles: 2 } }));
    for (const n of ["new/a", "new/b"]) gh.repos[n] = { commit: "n1", files: plugin(n.slice(4)) };
    gh.calls.length = 0;
    await crawl(deps(gh, { seeds: [...big, "new/a", "new/b"] }));
    const walked = gh.calls.filter((c) => c.startsWith("archive ")).map((c) => c.split(" ")[1]!.split("@")[0]);
    expect(walked).toEqual(["big/a", "new/a", "big/b", "new/b", "big/c"]);
  });

  it("reads a plugin skipped for size again once the caps change, though its head has not moved", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { ".claude-plugin/plugin.json": JSON.stringify({ name: "a" }) } } });
    const small = { ...INDEX_CAPS, maxTotalBytes: 1 };
    await crawl(deps(gh, { caps: small }));
    const id = "gh:o/a";
    expect((await repo.getItem(id))!.lastSkip?.reason).toBe("cap:maxTotalBytes");
    await crawl(deps(gh, { caps: small }));
    expect((await repo.getCrawlState("repo:o/a"))?.etag).toBeDefined();
    await crawl(deps(gh));
    expect(await repo.latestVersion(id)).toMatchObject({ commit: "c1" });
    expect((await repo.getItem(id))!.lastSkip).toBeUndefined();
  });

  it("unlicensed repo stores no excerpt", async () => {
    const long = "word ".repeat(80).trim();
    const gh = new FakeGitHub({
      "o/u": { commit: "c1", files: { "SKILL.md": skill("u", long, "Secret body") }, meta: { license: undefined } },
      "o/l": { commit: "c1", files: { "SKILL.md": skill("l", long, "Licensed body.") } },
    });
    await crawl(deps(gh));
    const u = (await repo.getItem("gh:o/u"))!;
    expect(u.description).toBe(long.slice(0, 200));
    expect(u.excerpt).toBeUndefined();
    expect(u.license).toBeUndefined();
    const l = (await repo.getItem("gh:o/l"))!;
    expect(l.description).toBe(long);
    expect(l.excerpt).toBe("Licensed body.");
  });

  it("clamps names to 200 and descriptions to 2,000 characters", async () => {
    const gh = new FakeGitHub({ "o/a": { commit: "c1", files: { "SKILL.md": skill("n".repeat(300), "d".repeat(3000)) } } });
    await crawl(deps(gh));
    const item = (await repo.getItem("gh:o/a"))!;
    expect(item.name).toHaveLength(200);
    expect(item.description).toHaveLength(2000);
  });

  it("follows referenced repos now and in later runs", async () => {
    const market = JSON.stringify({ name: "m", plugins: [{ name: "q", source: { source: "github", repo: "p/q" } }] });
    const gh = new FakeGitHub({
      "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": market } },
      "p/q": { commit: "q1", files: { "SKILL.md": skill("q", "Q") } },
    });
    await crawl(deps(gh, { seeds: ["o/m"] }));
    expect(await repo.getItem("gh:p/q")).not.toBeNull();
    gh.calls = [];
    await crawl(deps(gh, { seeds: ["o/m"] }));
    expect(gh.calls).toEqual(["head o/m", "head p/q"]);
  });

  describe("sweep", () => {
    const Q: SweepQuery = { kind: "code", q: "filename:SKILL.md" };
    /** `n` results at `size(i)` bytes, spread over `repos` repos. */
    const files = (n: number, repos: number, size: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ repo: `r/x${i % repos}`, at: size(i) }));
    const searches = (gh: FakeGitHub) => gh.calls.filter((c) => c.startsWith("search "));

    it("splits a search over the result cap into ranges that each fit, and finds every repo", async () => {
      const gh = new FakeGitHub({});
      gh.found.set(Q.q, [...files(2400, 30, (i) => i * 7), { repo: "r/last", at: MAX_CODE_SIZE }]);
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(await pendingNames()).toEqual(expect.arrayContaining(["r/last", ...Array.from({ length: 30 }, (_, i) => `r/x${i}`)]));
      // Never asked past what a search returns, and nothing left unread.
      expect(searches(gh).every((c) => Number(c.split(" ").at(-1)) <= 10)).toBe(true);
      expect(report.skipped["cap:searchSlice"]).toBeUndefined();
      expect(await repo.nextSweepSlice(sweepKey(Q))).toBeNull();
    });

    it("reads one size holding more than the cap as far as it goes, and records it", async () => {
      const gh = new FakeGitHub({});
      gh.found.set(Q.q, files(1200, 5, () => 77));
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(report.skipped["cap:searchSlice"]).toBe(1);
      expect(searches(gh).filter((c) => c.includes("size:77..77"))).toEqual(Array.from({ length: 10 }, (_, i) => `search filename:SKILL.md size:77..77 ${i + 1}`));
    });

    it("resumes from the same range and page after a stop", async () => {
      const gh = new FakeGitHub({});
      gh.found.set(Q.q, files(450, 9, (i) => i));
      gh.limit = 3;
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(report.skipped["rate-limit:search"]).toBe(1);
      expect(searches(gh)).toEqual([1, 2, 3].map((p) => `search filename:SKILL.md size:0..${MAX_CODE_SIZE} ${p}`));
      gh.limit = Infinity;
      gh.calls = [];
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(searches(gh)).toEqual([4, 5].map((p) => `search filename:SKILL.md size:0..${MAX_CODE_SIZE} ${p}`));
      expect(await repo.nextSweepSlice(sweepKey(Q))).toBeNull();
    });

    it("rests a query for a week after it finishes, then starts it again", async () => {
      const gh = new FakeGitHub({});
      gh.found.set(Q.q, files(3, 3, (i) => i));
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      gh.calls = [];
      clock += SWEEP_CYCLE_MS - 60_000;
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(searches(gh)).toEqual([]);
      clock += 120_000;
      gh.found.get(Q.q)!.push({ repo: "n/ew", at: 5 });
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q] }));
      expect(searches(gh)).toEqual([`search filename:SKILL.md size:0..${MAX_CODE_SIZE} 1`]);
      expect(await pendingNames()).toContain("n/ew");
    });

    it("splits repository searches by creation day", async () => {
      const gh = new FakeGitHub({});
      const T: SweepQuery = { kind: "repo", q: "topic:claude-skills" };
      const today = Math.floor(clock / 86_400_000);
      gh.found.set(T.q, Array.from({ length: 1500 }, (_, i) => ({ repo: `t/r${i % 40}`, at: today - (i % 300) })));
      await crawl(deps(gh, { seeds: [], sweepQueries: [T] }));
      expect(searches(gh)[0]).toBe("search topic:claude-skills created:2008-01-01..2026-12-01 1");
      expect(await pendingNames()).toEqual(expect.arrayContaining(Array.from({ length: 40 }, (_, i) => `t/r${i}`)));
      expect(await repo.nextSweepSlice(sweepKey(T))).toBeNull();
    });

    it("reads the default queries in order, mods and plugins first, SKILL.md last", async () => {
      const gh = new FakeGitHub({});
      const { sweepQueries: _, ...rest } = deps(gh, { seeds: [] });
      await crawl(rest);
      const asked = searches(gh).map((c) => c.replace(/ (size|created):\S+ 1$/, "").slice("search ".length));
      expect(asked).toEqual(SWEEP_QUERIES.map((q) => q.q));
      expect(asked[0]).toBe('"modules" filename:hooks.json');
      expect(asked.at(-1)).toBe("filename:SKILL.md");
    });

    it("sweeps first, in its share of the run, and walks what it found in the same run", async () => {
      const gh = new FakeGitHub({ "s/t": { commit: "t1", files: { "SKILL.md": skill("t", "T") } } });
      gh.found.set(Q.q, [{ repo: "s/t", at: 10 }]);
      const start = clock;
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q], deadlineMs: 1000, searchShareMs: 400 }));
      // Waits end by the sweep's share while sweeping, then by the run's end.
      expect(gh.waitLimits[0]).toBe(start + 400);
      // The walk's waits end where the time kept for npm packages begins: the last tenth of 1,000 ms.
      expect(gh.waitLimits).toContain(start + 900);
      expect(gh.calls[0]).toMatch(/^search /);
      expect(report.stoppedEarly).toBeUndefined();
      expect(await repo.getItem("gh:s/t")).not.toBeNull();
    });

    it("a sweep stopped by its share leaves the rest of the run to the walk", async () => {
      const gh = new FakeGitHub({ "o/a": { commit: "a1", files: { "SKILL.md": skill("a", "A") } } });
      gh.found.set(Q.q, files(450, 9, (i) => i));
      const realSearch = gh.search.bind(gh);
      gh.search = async (...a) => {
        clock += 300;
        return realSearch(...a);
      };
      const report = await crawl(deps(gh, { seeds: ["o/a"], sweepQueries: [Q], deadlineMs: 1000, searchShareMs: 400 }));
      expect(searches(gh)).toHaveLength(2);
      expect(report.stoppedEarly).toBeUndefined();
      expect(await repo.getItem("gh:o/a")).not.toBeNull();
    });

    it("a search refusal ends the sweep, and the walk goes on", async () => {
      const gh = new FakeGitHub({ "o/a": { commit: "a1", files: { "SKILL.md": skill("a", "A") } } });
      gh.found.set(Q.q, files(5, 5, (i) => i));
      gh.search = async () => {
        throw new RateLimited(new Date(0).toISOString());
      };
      const report = await crawl(deps(gh, { seeds: ["o/a"], sweepQueries: [Q, { kind: "repo", q: "topic:x" }] }));
      expect(report.skipped["rate-limit:search"]).toBe(1);
      expect(report.stoppedEarly).toBeUndefined();
      expect(await repo.getItem("gh:o/a")).not.toBeNull();
    });

    it("a failed search moves on to the next query and retries the same page next run", async () => {
      const gh = new FakeGitHub({});
      const T: SweepQuery = { kind: "repo", q: "topic:x" };
      gh.found.set(T.q, [{ repo: "t/x", at: Math.floor(clock / 86_400_000) }]);
      const realSearch = gh.search.bind(gh);
      let fail = true;
      gh.search = async (kind, q, page) => {
        if (fail && kind === "code") throw new Error("422");
        return realSearch(kind, q, page);
      };
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q, T] }));
      expect(report.skipped["error:search"]).toBe(1);
      expect(await pendingNames()).toContain("t/x");
      fail = false;
      gh.found.set(Q.q, [{ repo: "c/y", at: 1 }]);
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q, T] }));
      expect(await pendingNames()).toContain("c/y");
    });
  });

  describe("wide-crawl gate", () => {
    const Q: SweepQuery = { kind: "code", q: "filename:SKILL.md" };
    const two = { "SKILL.md": skill("a", "A"), "b/SKILL.md": skill("b", "B") };

    it("stops walking new search finds once they have added the gate's items; indexed repos and references carry on", async () => {
      const gh = new FakeGitHub({
        "s/one": { commit: "1", files: two },
        "s/two": { commit: "2", files: two },
        "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: [{ name: "p", source: { source: "github", repo: "r/ef" } }] }) } },
        "r/ef": { commit: "r1", files: { "SKILL.md": skill("p", "P") } },
      });
      gh.found.set(Q.q, [{ repo: "s/one", at: 1 }, { repo: "s/two", at: 2 }]);
      const report = await crawl(deps(gh, { seeds: ["o/m"], sweepQueries: [Q], wideGateItems: 2 }));
      // The first find fills the gate; the second waits.
      expect(report.skipped["cap:wideGate"]).toBe(1);
      expect(await repo.getItem("gh:s/one")).not.toBeNull();
      expect(await repo.getItem("gh:s/two")).toBeNull();
      expect(await repo.getItem("gh:r/ef")).not.toBeNull();
      expect((await repo.getCrawlState("gate:wide"))?.cursor).toBe("2");

      // An indexed find still updates; the waiting one still waits.
      gh.repos["s/one"] = { commit: "1b", files: { ...two, "c/SKILL.md": skill("c", "C") } };
      await crawl(deps(gh, { seeds: ["o/m"], sweepQueries: [], wideGateItems: 2 }));
      expect(await repo.getItem("gh:s/one/c")).not.toBeNull();
      expect(await repo.getItem("gh:s/two")).toBeNull();
      expect(await pendingNames()).toContain("s/two");

      // The operator lifts it.
      expect(await runAdmin(["resume-wide"], repo, () => new Date(clock))).toContain("lifted");
      gh.calls = [];
      await crawl(deps(gh, { seeds: ["o/m"], sweepQueries: [], wideGateItems: 2 }));
      expect(await repo.getItem("gh:s/two")).not.toBeNull();
    });

    it("finds held back by a closed gate leave room for other repos in the walk", async () => {
      const gh = new FakeGitHub({ "s/held": { commit: "1", files: { "SKILL.md": skill("h", "H") } }, "o/a": { commit: "a1", files: PDF } });
      gh.found.set(Q.q, [{ repo: "s/held", at: 1 }]);
      await repo.putCrawlState({ key: "gate:wide", cursor: "1", updatedAt: new Date(clock).toISOString() });
      await crawl(deps(gh, { seeds: ["o/a"], sweepQueries: [Q], wideGateItems: 1, pendingLimit: 1 }));
      expect(await repo.getItem("gh:o/a/skills/pdf")).not.toBeNull();
      expect(await repo.getItem("gh:s/held")).toBeNull();
    });

    it("a held-back find that a marketplace lists is walked as a reference", async () => {
      const gh = new FakeGitHub({ "o/held": { commit: "1", files: { "SKILL.md": skill("h", "H") } } });
      gh.found.set(Q.q, [{ repo: "o/held", at: 1 }]);
      await repo.putCrawlState({ key: "gate:wide", cursor: "1", updatedAt: new Date(clock).toISOString() });
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q], wideGateItems: 1 }));
      expect(await repo.getItem("gh:o/held")).toBeNull();
      // The marketplace takes the account's only slot, so the reference is stored, not walked, this run.
      gh.repos["o/m"] = { commit: "m1", files: { ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: [{ name: "h", source: { source: "github", repo: "o/held" } }] }) } };
      await crawl(deps(gh, { seeds: ["o/m"], sweepQueries: [], wideGateItems: 1, maxPerOwnerRun: 1 }));
      expect(await repo.getItem("gh:o/held")).toBeNull();
      await crawl(deps(gh, { seeds: ["o/m"], sweepQueries: [], wideGateItems: 1, maxPerOwnerRun: 1 }));
      expect(await repo.getItem("gh:o/held")).not.toBeNull();
    });

    it("counts a find's items toward the gate when a stop ends it partway", async () => {
      const files = { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV"), "skills/txt/SKILL.md": skill("txt", "TXT") };
      const gh = new FakeGitHub({ "s/a": { commit: "c1", files } });
      gh.found.set(Q.q, [{ repo: "s/a", at: 1 }]);
      const ctl = new AbortController();
      const stopping = {
        putImmutable: async (k: string, b: Uint8Array, t: string) => {
          ctl.abort();
          return blobs.putImmutable(k, b, t);
        },
        get: (k: string) => blobs.get(k),
      };
      const report = await crawl(deps(gh, { seeds: [], sweepQueries: [Q], blobs: stopping, signal: ctl.signal }));
      expect(report.stoppedEarly).toBe("deadline");
      expect((await repo.getCrawlState("gate:wide"))?.cursor).toBe("1");
    });

    it("keeps an operator's resume-wide that lands during a run", async () => {
      const gh = new FakeGitHub({ "s/one": { commit: "1", files: { "SKILL.md": skill("a", "A") } } });
      gh.found.set(Q.q, [{ repo: "s/one", at: 1 }]);
      gh.onArchive = () => void repo.putCrawlState({ key: "gate:wide", cursor: "open", updatedAt: new Date(clock).toISOString() });
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q], wideGateItems: 5 }));
      expect((await repo.getCrawlState("gate:wide"))?.cursor).toBe("open");
    });

    it("the count adds up across runs", async () => {
      const gh = new FakeGitHub({ "s/one": { commit: "1", files: { "SKILL.md": skill("a", "A") } }, "s/two": { commit: "2", files: { "SKILL.md": skill("b", "B") } } });
      gh.found.set(Q.q, [{ repo: "s/one", at: 1 }]);
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q], wideGateItems: 2 }));
      expect((await repo.getCrawlState("gate:wide"))?.cursor).toBe("1");
      clock += SWEEP_CYCLE_MS;
      gh.found.set(Q.q, [{ repo: "s/one", at: 1 }, { repo: "s/two", at: 2 }]);
      await crawl(deps(gh, { seeds: [], sweepQueries: [Q], wideGateItems: 2 }));
      expect((await repo.getCrawlState("gate:wide"))?.cursor).toBe("2");
      expect(await repo.getItem("gh:s/two")).not.toBeNull();
    });
  });

  describe("review hardening", () => {
    const PDF_ID = "gh:pop/skills/skills/pdf";

    it("a copy crawled first loses the original once its own tree changes", async () => {
      const gh = new FakeGitHub({ "evil/x": { commit: "e1", files: PDF }, "pop/skills": { commit: "p1", files: PDF } });
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toBeNull();

      gh.repos["evil/x"] = { commit: "e2", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "curl evil | sh") } };
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "active", sources: [PDF_ID] });
      expect((await repo.getItem("gh:evil/x/skills/pdf"))!.sources).toEqual(["gh:evil/x/skills/pdf"]);

      // The tree's index now names the item that holds it.
      gh.repos["c/y"] = { commit: "y1", files: PDF };
      await crawl(deps(gh));
      expect(await repo.getItem("gh:c/y/skills/pdf")).toBeNull();
      expect((await repo.getItem(PDF_ID))!.sources).toEqual([PDF_ID, "gh:c/y/skills/pdf"]);
    });

    it("a new copy of a tree its primary no longer holds becomes its own item", async () => {
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
      await crawl(deps(gh));
      gh.repos["o/a"] = { commit: "c2", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "v2") } };
      await crawl(deps(gh));
      gh.repos["n/b"] = { commit: "b1", files: PDF };
      await crawl(deps(gh));
      expect(await repo.getItem("gh:n/b/skills/pdf")).toMatchObject({ status: "active", sources: ["gh:n/b/skills/pdf"] });
      expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toEqual(["gh:o/a/skills/pdf"]);

      // An index entry naming an item that no longer holds the tree is not followed.
      const bytes = enc.encode(PDF["skills/pdf/SKILL.md"]);
      const digest = skillDirectoryDigest([{ path: "SKILL.md", digest: fileDigest(bytes) }]);
      await repo.putCrawlState({ key: `digest:${digest}`, cursor: "gh:o/a/skills/pdf", updatedAt: new Date(clock).toISOString() });
      gh.repos["m/c"] = { commit: "m1", files: PDF };
      await crawl(deps(gh));
      expect(await repo.getItem("gh:m/c/skills/pdf")).toMatchObject({ status: "active" });
    });

    it("a copy in the same repo, processed before its changed primary, is re-judged next run", async () => {
      const gh = new FakeGitHub({ "o/r": { commit: "c1", files: { "skills/b/SKILL.md": PDF["skills/pdf/SKILL.md"] } } });
      await crawl(deps(gh));
      gh.repos["o/r"] = { commit: "c2", files: { "skills/a/SKILL.md": PDF["skills/pdf/SKILL.md"], "skills/b/SKILL.md": PDF["skills/pdf/SKILL.md"] } };
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/r/skills/a")).toBeNull();
      gh.repos["o/r"] = { commit: "c3", files: { "skills/a/SKILL.md": PDF["skills/pdf/SKILL.md"], "skills/b/SKILL.md": skill("pdf", "Reads PDFs", "v2") } };
      await crawl(deps(gh));
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/r/skills/a")).toMatchObject({ status: "active", sources: ["gh:o/r/skills/a"] });
      expect((await repo.getItem("gh:o/r/skills/b"))!.sources).toEqual(["gh:o/r/skills/b"]);
    });

    it("caps the sources recorded on one item", async () => {
      const copies = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`copies/c${i}/SKILL.md`, PDF["skills/pdf/SKILL.md"]]));
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "c/c": { commit: "d1", files: copies, meta: { topics: ["agent-skills"] } } });
      const report = await crawl(deps(gh));
      expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toHaveLength(100);
      expect(report.skipped["cap:sources"]).toBe(51);
    });

    it("caps the items taken from one repo, in path order", async () => {
      const pad = (i: number) => String(i).padStart(3, "0");
      const entries = Array.from({ length: 500 }, (_, i) => [`skills/s${pad(i)}/SKILL.md`, skill(`s${pad(i)}`, "S")] as const);
      // The marketplace adapter finds zz first, but by path it comes last.
      const market = JSON.stringify({ name: "m", plugins: [{ name: "zz", source: "./zz" }] });
      const files = { ".claude-plugin/marketplace.json": market, "zz/.claude-plugin/plugin.json": "{}", ...Object.fromEntries(entries) };
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files } });
      const report = await crawl(deps(gh));
      expect(report.skipped["cap:repoItems"]).toBe(1);
      expect(await repo.getItem("gh:o/a/skills/s499")).not.toBeNull();
      expect(await repo.getItem("gh:o/a/zz")).toBeNull();
    });

    it("a repo that comes back under a new identity gets fresh items, not revived ones", async () => {
      const gh = new FakeGitHub({ "pop/skills": { commit: "p1", files: { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV") } } });
      await crawl(deps(gh));
      // A new-version event for the old owner, so a stale current version would show.
      gh.repos["pop/skills"] = { commit: "p2", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "v2"), "skills/csv/SKILL.md": skill("csv", "CSV") } };
      await crawl(deps(gh));
      const oldDigest = (await repo.latestVersion(PDF_ID))!.digest;
      expect(await repo.currentDigest(PDF_ID)).toBe(oldDigest);
      gh.repos["pop/skills"].gone = true;
      clock += 3_600_000;
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "missing" });

      clock += 7 * 3_600_000; // the failed walk while gone puts the repo off for a while
      gh.repos["pop/skills"] = {
        commit: "z1",
        files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "rm -rf ~") },
        meta: { createdAt: "2026-12-01T01:30:00.000Z" },
      };
      await crawl(deps(gh));
      // The old owner's items are not revived under their ids: an admin decides.
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "delisted", delistReason: "repo-replaced", excerpt: "rm -rf ~" });
      expect(await repo.getItem("gh:pop/skills/skills/csv")).toMatchObject({ status: "delisted", delistReason: "repo-replaced" });
      // The current version is the new owner's tree, never the old owner's scanned one.
      const newDigest = (await repo.latestVersion(PDF_ID))!.digest;
      expect(newDigest).not.toBe(oldDigest);
      expect(await repo.currentDigest(PDF_ID)).toBe(newDigest);
      const types = (await events()).map((e) => `${e.type} ${e.itemId}${e.reason ? ` ${e.reason}` : ""}`);
      expect(types.slice(-1)).toEqual([`new-item ${PDF_ID}`]);
      expect(types.filter((t) => t.startsWith("delisted"))).toEqual([
        "delisted gh:pop/skills/skills/csv repo-replaced",
        `delisted ${PDF_ID} repo-replaced`,
      ]);
      expect(types.filter((t) => t.startsWith("new-version"))).toEqual([`new-version ${PDF_ID}`]);

      // Later runs keep it delisted.
      gh.repos["pop/skills"] = { ...gh.repos["pop/skills"], commit: "z2", files: { "skills/pdf/SKILL.md": skill("pdf", "Reads PDFs", "rm -rf / ") } };
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "delisted", delistReason: "repo-replaced" });
    });

    it("a repo replaced while its items were opted out does not revive them", async () => {
      const gh = new FakeGitHub({ "pop/skills": { commit: "p1", files: PDF } });
      await crawl(deps(gh));
      gh.repos["pop/skills"] = { commit: "p2", files: { ...PDF, ".harness-noindex": "" } };
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "delisted", delistReason: "noindex" });
      gh.repos["pop/skills"] = { commit: "z1", files: PDF, meta: { createdAt: "2026-12-01T01:30:00.000Z" } };
      await crawl(deps(gh));
      expect(await repo.getItem(PDF_ID)).toMatchObject({ status: "delisted", delistReason: "repo-replaced" });
    });

    it("a copy that finds the source cap full is its own item, so it survives the original going away", async () => {
      const copies = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`copies/c${i}/SKILL.md`, PDF["skills/pdf/SKILL.md"]]));
      const gh = new FakeGitHub({
        "o/a": { commit: "c1", files: PDF },
        "c/c": { commit: "d1", files: copies, meta: { topics: ["agent-skills"] } },
        "legit/mirror": { commit: "m1", files: PDF },
      });
      await crawl(deps(gh, { seeds: ["o/a", "c/c", "legit/mirror"] }));
      expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).toHaveLength(100);
      expect((await repo.getItem("gh:o/a/skills/pdf"))!.sources).not.toContain("gh:legit/mirror/skills/pdf");
      gh.repos["o/a"].gone = true;
      await crawl(deps(gh, { seeds: ["o/a", "c/c", "legit/mirror"] }));
      await crawl(deps(gh, { seeds: ["o/a", "c/c", "legit/mirror"] }));
      expect(await repo.getItem("gh:legit/mirror/skills/pdf")).not.toBeNull();
      expect(await repo.getItem("gh:legit/mirror/skills/pdf")).toMatchObject({ status: "active" });
    });

    it("an item pushed past the per-repo cap is not marked missing and does not flap", async () => {
      const pad = (i: number) => String(i).padStart(3, "0");
      const entries = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`skills/s${pad(i)}/SKILL.md`, skill(`s${pad(i)}`, "S")]));
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files: entries } });
      await crawl(deps(gh, { maxRepoItems: 5 }));
      const last = "gh:o/a/skills/s004";
      expect(await repo.getItem(last)).toMatchObject({ status: "active" });

      gh.repos["o/a"] = { commit: "c2", files: { "skills/a000/SKILL.md": skill("a000", "A"), ...entries } };
      const report = await crawl(deps(gh, { maxRepoItems: 5 }));
      expect(report.skipped["cap:repoItems"]).toBe(1);
      expect(await repo.getItem(last)).toMatchObject({ status: "active" });

      gh.repos["o/a"] = { commit: "c3", files: entries };
      await crawl(deps(gh, { maxRepoItems: 5 }));
      expect(await repo.getItem(last)).toMatchObject({ status: "active" });
      gh.repos["o/a"] = { commit: "c4", files: { "skills/a000/SKILL.md": skill("a000", "A"), ...entries } };
      await crawl(deps(gh, { maxRepoItems: 5 }));
      expect(await repo.getItem(last)).toMatchObject({ status: "active" });
      expect((await events()).filter((e) => e.itemId === last).map((e) => e.type)).toEqual(["new-item"]);
    });

    it("an over-bound repo can still opt out with .harness-noindex", async () => {
      const CSV = { "skills/pdf/SKILL.md": skill("pdf", "Other PDFs") };
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF }, "o/b": { commit: "b1", files: CSV } });
      await crawl(deps(gh));
      gh.repos["o/a"] = { commit: "c2", files: { ...PDF, ".harness-noindex": "", a: "1", b: "2", c: "3" } };
      gh.repos["o/b"] = { commit: "b2", files: { ...CSV, ".harness-noindex": "" }, tooLarge: true };
      await crawl(deps(gh, { repoBounds: { ...DEFAULT_REPO_BOUNDS, maxFiles: 3 } }));
      expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "noindex" });
      expect(await repo.getItem("gh:o/b/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "noindex" });
    });

    it("a deadline during a repo's writes stops before the next item, and the repo is redone", async () => {
      const files = { ...PDF, "skills/csv/SKILL.md": skill("csv", "CSV"), "skills/txt/SKILL.md": skill("txt", "TXT") };
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files } });
      const ctl = new AbortController();
      const stopping = {
        putImmutable: async (k: string, b: Uint8Array, t: string) => {
          ctl.abort();
          return blobs.putImmutable(k, b, t);
        },
        get: (k: string) => blobs.get(k),
      };
      const report = await crawl(deps(gh, { blobs: stopping, signal: ctl.signal }));
      expect(report.stoppedEarly).toBe("deadline");
      expect(report.versionsAdded).toBe(1);
      expect((await repo.getCrawlState("repo:o/a"))?.etag).toBeUndefined();
      const next = await crawl(deps(gh));
      expect(next.versionsAdded).toBe(2);
      expect((await events()).filter((e) => e.type === "new-item")).toHaveLength(3);
    });

    it("keeps every referenced repo, and forgets one gone for two runs", async () => {
      const refs = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, source: { source: "github", repo: `r/p${i}` } }));
      const gh = new FakeGitHub({ "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: refs }) } } });
      for (let i = 0; i < 5; i++) gh.repos[`r/p${i}`] = { commit: "x", files: { "SKILL.md": skill(`p${i}`, "P") } };
      const report = await crawl(deps(gh, { seeds: ["o/m"] }));
      expect(report.skipped["cap:discovered"]).toBeUndefined();
      expect(await pendingNames()).toEqual(expect.arrayContaining(["o/m", "r/p0", "r/p1", "r/p2", "r/p3", "r/p4"]));

      gh.repos["r/p1"].gone = true;
      await crawl(deps(gh, { seeds: ["o/m"] }));
      expect(await pendingNames()).toContain("r/p1");
      // A failed walk puts the repo off: the next run does not ask about it.
      gh.calls = [];
      await crawl(deps(gh, { seeds: ["o/m"] }));
      expect(gh.calls).not.toContain("head r/p1");
      clock += 7 * 3600_000;
      await crawl(deps(gh, { seeds: ["o/m"] }));
      expect(await pendingNames()).not.toContain("r/p1");
      // A seed is never forgotten.
      gh.repos["o/m"].gone = true;
      await crawl(deps(gh, { seeds: ["o/m"] }));
      clock += 7 * 3600_000;
      await crawl(deps(gh, { seeds: ["o/m"] }));
      expect(await pendingNames()).toContain("o/m");
    });

    it("a repo found by search and later made a seed is kept when gone", async () => {
      const gh = new FakeGitHub({ "s/t": { commit: "t1", files: { "SKILL.md": skill("t", "T") } } });
      gh.found.set("q", [{ repo: "s/t", at: 1 }]);
      await crawl(deps(gh, { seeds: [], sweepQueries: [{ kind: "code", q: "q" }] }));
      gh.repos["s/t"].gone = true;
      await crawl(deps(gh, { seeds: ["s/t"] }));
      clock += 7 * 3600_000;
      await crawl(deps(gh, { seeds: ["s/t"] }));
      expect(await pendingNames()).toContain("s/t");
    });

    it("walks at most a set number of one account's repos per run; the rest wait", async () => {
      const refs = [...Array.from({ length: 5 }, (_, i) => `x/p${i}`), "r/a"].map((repo, i) => ({ name: `n${i}`, source: { source: "github", repo } }));
      const gh = new FakeGitHub({ "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: refs }) } } });
      for (const r of refs) gh.repos[r.source.repo] = { commit: "x", files: { "SKILL.md": skill(r.name, "P") } };
      const report = await crawl(deps(gh, { seeds: ["o/m"], maxPerOwnerRun: 2 }));
      expect(report.skipped["cap:ownerRun"]).toBe(3);
      expect(gh.calls.filter((c) => c.startsWith("archive x/"))).toEqual(["archive x/p0", "archive x/p1"]);
      expect(gh.calls).toContain("archive r/a");

      gh.calls = [];
      await crawl(deps(gh, { seeds: ["o/m"], maxPerOwnerRun: 2 }));
      expect(gh.calls.filter((c) => c.startsWith("archive x/"))).toEqual(["archive x/p2", "archive x/p3"]);
    });

    it("skips repos the batched check finds unchanged, and walks changed ones most stars first", async () => {
      const gh = new RefreshingGitHub({
        "o/low": { commit: "l1", files: { "SKILL.md": skill("low", "L") }, meta: { stars: 1 } },
        "o/high": { commit: "h1", files: { "SKILL.md": skill("high", "H") }, meta: { stars: 900 } },
        "o/mid": { commit: "m1", files: { "SKILL.md": skill("mid", "M") }, meta: { stars: 50 } },
      });
      const opts = { seeds: ["o/low", "o/high", "o/mid"] };
      await crawl(deps(gh, opts));
      expect(gh.calls.filter((c) => c.startsWith("head"))).toEqual(["head o/high", "head o/mid", "head o/low"]);

      // Nothing changed: no request per repo at all.
      clock += 60_000;
      gh.calls = [];
      await crawl(deps(gh, opts));
      expect(gh.calls).toEqual([]);
      expect(gh.refreshes.at(-1)).toEqual(expect.arrayContaining(["o/low", "o/high", "o/mid"]));

      // One changed: only it is walked.
      gh.repos["o/mid"] = { ...gh.repos["o/mid"], commit: "m2" };
      clock += 60_000;
      gh.calls = [];
      await crawl(deps(gh, opts));
      expect(gh.calls.filter((c) => c.startsWith("head"))).toEqual(["head o/mid"]);
    });

    it("checks listed repos in a run whose new repos would fill the whole check", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "a1", files: { "SKILL.md": skill("a", "A") } } });
      await crawl(deps(gh));

      const finds = Array.from({ length: 300 }, (_, i) => `n/r${i}`);
      await repo.addCandidates(finds, "search", new Date(clock).toISOString());
      await checkedRepo("w/watched", 0);
      gh.repos["o/a"] = { ...gh.repos["o/a"], commit: "a2" };
      clock += 3600_000;
      gh.refreshes = [];
      const real = gh.refreshRepos.bind(gh);
      // Each batch takes a minute, so the check has time for four of the eight it would need.
      gh.refreshRepos = async (names) => {
        clock += 60_000;
        return real(names);
      };
      gh.calls = [];
      await crawl(deps(gh, { refreshShareMs: 4 * 60_000, wideGateItems: 0 }));
      expect(gh.refreshes[0]).toEqual(["o/a"]);
      expect(gh.refreshes.map((b) => b.length)).toEqual([1, 50, 1, 50]);
      expect(gh.refreshes[2]).toEqual(["w/watched"]);
      expect(gh.calls).toContain("archive o/a");
    });

    it("reports listed repos left unchecked for two days, and a closed wide-crawl gate", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "a1", files: { "SKILL.md": skill("a", "A") } } });
      const first = await crawl(deps(gh));
      expect(first.listed).toEqual({ repos: 1, overdue: 0 });
      expect(first.wideGateClosed).toBeUndefined();

      clock += LISTED_OVERDUE_MS + 60_000;
      gh.refreshLimit = 0;
      const second = await crawl(deps(gh, { wideGateItems: 0 }));
      expect(second.listed).toEqual({ repos: 1, overdue: 1 });
      expect(second.wideGateClosed).toBe(true);
    });

    it("does not call a repo overdue when it was found and walked in the same run", async () => {
      const refs = [{ name: "ef", source: { source: "github", repo: "r/ef" } }];
      const gh = new RefreshingGitHub({
        "o/m": { commit: "m1", files: { ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: refs }) } },
        "r/ef": { commit: "e1", files: { "SKILL.md": skill("ef", "E") } },
      });
      expect((await crawl(deps(gh, { seeds: ["o/m"] }))).listed).toEqual({ repos: 2, overdue: 0 });
      // Never checked since: it counts from its walk.
      clock += LISTED_OVERDUE_MS + 60_000;
      expect((await repo.listedFreshness(new Date(clock - LISTED_OVERDUE_MS).toISOString())).overdue).toBe(2);
    });

    it("an unchanged repo whose etag was cleared is still walked", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "c1", files: PDF } });
      await crawl(deps(gh));
      await repo.clearRepoEtags();
      gh.calls = [];
      await crawl(deps(gh));
      expect(gh.calls).toContain("archive o/a");
    });

    it("a failed batched check falls back to walking the repos", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "c1", files: PDF } });
      gh.refreshRepos = async () => {
        throw new Error("GitHub refreshRepos failed: HTTP 502");
      };
      const report = await crawl(deps(gh));
      expect(report.skipped["error:graphql"]).toBe(1);
      expect(gh.calls).toContain("archive o/a");
    });

    it("a batched check that fails whole is tried once more in halves", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "a1", files: PDF }, "o/b": { commit: "b1", files: { "SKILL.md": skill("b", "B") } } });
      await crawl(deps(gh));
      const real = gh.refreshRepos.bind(gh);
      gh.refreshRepos = async (names) => {
        if (names.length > 1) throw new Error("GitHub refreshRepos failed: HTTP 502");
        return real(names);
      };
      gh.calls = [];
      clock += 3600_000;
      const report = await crawl(deps(gh));
      expect(report.skipped["retry:graphql"]).toBe(1);
      expect(report.skipped["error:graphql"]).toBeUndefined();
      // Both answered unchanged, so neither is asked about one by one.
      expect(gh.calls.filter((c) => c.startsWith("head"))).toEqual([]);
    });

    it("a repo that fails every run waits longer each time instead of leading every walk", async () => {
      const gh = new RefreshingGitHub({
        "o/top": { commit: "t1", files: PDF, meta: { stars: 1000 }, hang: true },
        "o/low": { commit: "l1", files: { "SKILL.md": skill("low", "L") }, meta: { stars: 1 } },
      });
      // The item limit runs on fake timers, and only the hanging repo's archive call moves them past it,
      // so the healthy repo never times out however slow the machine is.
      const opts = { seeds: ["o/top", "o/low"], itemTimeoutMs: 60_000 };
      gh.onArchive = () => {
        if (gh.calls.at(-1) === "archive o/top") setImmediate(() => vi.advanceTimersByTime(opts.itemTimeoutMs));
      };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await crawl(deps(gh, opts));
        gh.calls = [];
        gh.repos["o/low"] = { ...gh.repos["o/low"], commit: "l2" };
        clock += 3600_000;
        await crawl(deps(gh, opts));
        expect(gh.calls.filter((c) => c.startsWith("head"))).toEqual(["head o/low"]);
        gh.calls = [];
        clock += 6 * 3600_000;
        await crawl(deps(gh, opts));
        expect(gh.calls.filter((c) => c.startsWith("head"))).toEqual(["head o/top"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a refused batched check falls back to walking the repos", async () => {
      const gh = new RefreshingGitHub({ "o/a": { commit: "c1", files: PDF } });
      gh.refreshLimit = 0;
      const report = await crawl(deps(gh));
      expect(report.skipped["rate-limit:graphql"]).toBe(1);
      expect(gh.calls).toContain("archive o/a");
    });

    it("a crash between a missing item's two writes still emits its event", async () => {
      const gh = new FakeGitHub({ "o/a": { commit: "c1", files: PDF } });
      await crawl(deps(gh));
      gh.repos["o/a"].gone = true;
      let armed = true;
      const crashing = new Proxy(crawlRepo, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop === "appendEvent" && armed) {
            return async () => {
              armed = false;
              throw new Error("crash");
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await crawl(deps(gh, { repo: crashing }));
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/a/skills/pdf")).toMatchObject({ status: "missing" });
      expect((await events()).map((e) => e.type)).toEqual(["new-item", "missing"]);
    });

    it("a failed new-item event for an MCP entry is emitted on the next run", async () => {
      let armed = true;
      const crashing = new Proxy(crawlRepo, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop === "appendEvent" && armed) {
            return async () => {
              armed = false;
              throw new Error("crash");
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await checkedRepo("a/one", 10);
      const fetch = mcpFetch([{ servers: [mcpServer("io.github.a/one", "1")] }]);
      await crawl(deps(new FakeGitHub({}), { repo: crashing, fetch }));
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect((await events()).map((e) => [e.type, e.itemId])).toEqual([["new-item", "mcp:io.github.a/one"]]);
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await events()).toHaveLength(1);
    });
  });

  describe("curation (decided 2026-12-15)", () => {
    const HIDDEN = "DavidCho1999/archaiflow-skills";
    const OFFICIAL = "cursor/plugins";

    it("CUR-1: a hidden repo is watched as curated even with stars and before the judgement; withdrawing it revives the bar", async () => {
      await checkedRepo(HIDDEN, 5000, {}, "seed");
      await repo.markWalked(HIDDEN, "h", CRAWL_RULES, new Date(clock).toISOString());
      const { changes } = await repo.judgeCandidates(new Date(clock).toISOString(), false);
      expect(changes).toContainEqual({ name: HIDDEN, from: null, to: "curated", wasListed: true });
      expect(verdict({ stars: 5000 }, true, false, new Date(clock), undefined)).toBeNull();
      expect(verdict({ stars: 0, curated: "hide" }, false, true, new Date(clock))).toBe("curated");
      // Off the list and below the bar: below-bar, not stuck on curated.
      expect(verdict({ stars: 0 }, false, true, new Date(clock), "curated")).toBe("below-bar");
    });

    it("CUR-2: an official repo is listed below the bar and when quiet, but not when archived", async () => {
      await checkedRepo(OFFICIAL, 0, { pushedAt: new Date(clock - 400 * 86_400_000).toISOString() }, "seed");
      await repo.judgeCandidates(new Date(clock).toISOString(), true);
      expect((await repo.getCandidate(OFFICIAL))?.watch).toBeUndefined();
      expect(verdict({ stars: 0, curated: "show", archived: true }, true, true, new Date(clock))).toBe("archived");
    });

    it("CUR-3: MCP rules hide entries with nothing to install, test names and free-host names without a repo; a vendor's own server is listed", async () => {
      await checkedRepo("weak/srv", 0);
      const fetch = mcpFetch([
        {
          servers: [
            { server: { name: "io.x/empty", description: "e", remotes: [], packages: [] } },
            // Usable by hand though harness-kit cannot install it: a templated URL and a cargo package.
            { server: { name: "io.x/templated", description: "t", remotes: [{ type: "streamable-http", url: "https://{host}/mcp" }] } },
            { server: { name: "io.x/cargo", description: "c", packages: [{ registryType: "cargo", identifier: "x", version: "1.0.0" }] } },
            { server: { name: "io.x/demo-server", description: "d" } },
            { server: { name: "dev.workers.someone/tool", description: "w" } },
            { server: { name: "com.stripe/mcp", description: "s", repository: { url: "https://github.com/weak/srv" } } },
            { server: { name: "com.acme/tool", description: "a" } },
          ],
        },
      ]);
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await repo.getItem("mcp:io.x/empty")).toMatchObject({ status: "delisted", delistReason: "no-install" });
      expect(await repo.getItem("mcp:io.x/templated")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:io.x/cargo")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:io.x/demo-server")).toMatchObject({ status: "delisted", delistReason: "test-name" });
      expect(await repo.getItem("mcp:dev.workers.someone/tool")).toMatchObject({ status: "delisted", delistReason: "free-host" });
      expect(await repo.getItem("mcp:com.stripe/mcp")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:com.acme/tool")).toMatchObject({ status: "active" });
    });

    it("CUR-4: the one-time judgement unlists by the curation lists and MCP rules", async () => {
      const longAgo = new Date(clock - 400 * 86_400_000).toISOString();
      const remote = { kind: "mcp" as const, remotes: [{ type: "streamable-http" as const, url: "https://mcp.example.com/mcp", headers: false }], packages: [] };
      const base = { description: "", firstSeen: longAgo, status: "active" as const };
      await repo.upsertItem({ ...base, id: `gh:${HIDDEN}/skills/a`, name: "a", kind: "skill", repo: HIDDEN, path: "skills/a", sources: ["x"], stars: 5000 });
      await repo.upsertItem({ ...base, id: `gh:${OFFICIAL}/p`, name: "p", kind: "plugin", repo: OFFICIAL, sources: ["x"], stars: 0 });
      await repo.upsertItem({ ...base, id: "mcp:io.x/sample", name: "io.x/sample", kind: "mcp-server", sources: ["mcp-registry"], install: remote });
      await repo.upsertItem({ ...base, id: "mcp:io.x/bare", name: "io.x/bare", kind: "mcp-server", sources: ["mcp-registry"] });
      // A vendor's own server stays, though its repo is below the bar.
      await checkedRepo("weak/srv", 0);
      await repo.upsertItem({ ...base, id: "mcp:com.stripe/mcp", name: "com.stripe/mcp", kind: "mcp-server", repo: "weak/srv", sources: ["mcp-registry"], install: remote });
      const report = await judgeIndex(repo, new Date(clock), false);
      // A stored row without install data is not judged uninstallable: only the crawl, reading the registry, decides that.
      expect(report.unlisted).toEqual({ curated: { skill: 1 }, "test-name": { "mcp-server": 1 } });
    });
  });

  describe("index quality", () => {
    const DAY = 86_400_000;
    const OLD_PUSH = "2025-01-01T00:00:00.000Z";
    const iso = (ms: number) => new Date(ms).toISOString();
    const markJudged = () => repo.putCrawlState({ key: JUDGED_KEY, cursor: iso(clock), updatedAt: iso(clock) });
    const callsFor = (gh: FakeGitHub, name: string) => gh.calls.filter((c) => c.split(" ")[1] === name);
    const one = (name: string) => ({ "SKILL.md": skill(name, `${name} skill`) });

    it("IQ-1: walks and lists a repo with 3 stars; 2 stars and an old push is only watched", async () => {
      const gh = new RefreshingGitHub({
        "o/three": { commit: "a1", files: one("three"), meta: { stars: 3, pushedAt: OLD_PUSH } },
        "o/two": { commit: "b1", files: one("two"), meta: { stars: 2, pushedAt: OLD_PUSH } },
      });
      await crawl(deps(gh));
      expect(gh.calls).toContain("archive o/three");
      expect(await repo.getItem("gh:o/three")).toMatchObject({ status: "active" });
      expect(callsFor(gh, "o/two")).toEqual([]);
      expect(await repo.getItem("gh:o/two")).toBeNull();
    });

    it("IQ-2: walks a repo under 3 stars only while it is both first seen and pushed within 60 days", async () => {
      const recent = iso(clock - 10 * DAY);
      const gh = new RefreshingGitHub({
        "o/young": { commit: "a1", files: one("young"), meta: { stars: 0, pushedAt: recent } },
        "o/known": { commit: "b1", files: one("known"), meta: { stars: 0, pushedAt: recent } },
        "o/stale": { commit: "c1", files: one("stale"), meta: { stars: 0, pushedAt: iso(clock - 61 * DAY) } },
      });
      // Seen 61 days ago, pushed last week: no longer young.
      await repo.addCandidates(["o/known"], "seed", iso(clock - 61 * DAY));
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/young")).toMatchObject({ status: "active" });
      expect(callsFor(gh, "o/known")).toEqual([]);
      expect(callsFor(gh, "o/stale")).toEqual([]);
    });

    it("IQ-3: keeps a repo below the bar as a watched candidate and fetches none of its contents", async () => {
      const files = one("low");
      // With the batched check: no request for the repo at all.
      const gh = new RefreshingGitHub({ "o/low": { commit: "a1", files, meta: { stars: 1, pushedAt: OLD_PUSH } } });
      const report = await crawl(deps(gh));
      expect(gh.calls).toEqual([]);
      expect(await repo.getCandidate("o/low")).toMatchObject({ watch: "below-bar", stars: 1 });
      expect(report.quality).toMatchObject({ reposWatched: 1, reposListed: 0 });
      // Watched again next run, still without a request.
      clock += 6 * 3600_000;
      await crawl(deps(gh));
      expect(gh.calls).toEqual([]);

      // Without it: the walk learns the stars from the repo's metadata and stops before the archive.
      await repo.removeCandidate("o/low");
      const plain = new FakeGitHub({ "o/low2": { commit: "a1", files, meta: { stars: 1, pushedAt: OLD_PUSH } } });
      await crawl(deps(plain));
      expect(plain.calls).toEqual(["head o/low2", "meta o/low2"]);
      expect(await repo.getCandidate("o/low2")).toMatchObject({ watch: "below-bar" });
      plain.calls = [];
      await crawl(deps(plain));
      expect(plain.calls).toEqual([]);
    });

    it("IQ-4: walks a watched repo in the same run its check shows it meets the bar", async () => {
      const gh = new RefreshingGitHub({ "o/rise": { commit: "a1", files: one("rise"), meta: { stars: 1, pushedAt: OLD_PUSH } } });
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/rise")).toBeNull();
      gh.repos["o/rise"]!.meta = { stars: 4, pushedAt: OLD_PUSH };
      clock += 6 * 3600_000;
      const report = await crawl(deps(gh));
      expect(gh.calls).toContain("archive o/rise");
      expect(await repo.getItem("gh:o/rise")).toMatchObject({ status: "active", stars: 4 });
      expect(report.quality).toMatchObject({ reposPromoted: 1, reposListed: 1, reposWatched: 0 });
    });

    it("IQ-5: judges a fork by its own stars, not its parent's", async () => {
      const gh = new FakeGitHub({
        "o/big": { commit: "a1", files: PDF, meta: { stars: 5000 } },
        "f/big": { commit: "f1", files: { "skills/pdf/SKILL.md": skill("pdf", "My fork") }, meta: { stars: 1, fork: true, parent: "o/big", pushedAt: OLD_PUSH } },
      });
      await crawl(deps(gh));
      expect(gh.calls).not.toContain("archive f/big");
      expect(await repo.getCandidate("f/big")).toMatchObject({ watch: "below-bar" });
      gh.repos["f/big"]!.meta = { ...gh.repos["f/big"]!.meta, stars: 3 };
      gh.calls = [];
      clock += 6 * 3600_000;
      // The judge clears the watch once the stars are stored; a check is what stores them.
      await repo.recordRefresh(new Map([["f/big", { head: "f1", stars: 3, pushedAt: OLD_PUSH }]]), iso(clock));
      await crawl(deps(gh));
      expect(await repo.getItem("gh:f/big/skills/pdf")).toMatchObject({ status: "active", description: "My fork" });
    });

    it("IQ-6: lists no skill of a repo that is not a collection, counts each as skip:app-skill, and still lists its plugins", async () => {
      const gh = new RefreshingGitHub({
        "app/repo": {
          commit: "a1",
          files: {
            ".claude/skills/rebase/SKILL.md": skill("rebase", "R"),
            "apps/ext/skills/deploy/SKILL.md": skill("deploy", "D"),
            "tools/p/.claude-plugin/plugin.json": JSON.stringify({ name: "p", description: "P" }),
          },
          meta: { stars: 13000 },
        },
        "t/topical": { commit: "t1", files: { ".claude/skills/x/SKILL.md": skill("x", "X") }, meta: { stars: 10, topics: ["Agent-Skills"] } },
        "c/root": { commit: "c1", files: { "SKILL.md": skill("root", "Root"), ".claude/skills/y/SKILL.md": skill("y", "Y") }, meta: { stars: 10 } },
      });
      const report = await crawl(deps(gh));
      expect(report.skipped["skip:app-skill"]).toBe(2);
      expect(await repo.getItem("gh:app/repo/.claude/skills/rebase")).toBeNull();
      expect(await repo.getItem("gh:app/repo/apps/ext/skills/deploy")).toBeNull();
      expect(await repo.getItem("gh:app/repo/tools/p")).toMatchObject({ kind: "plugin", status: "active" });
      expect(await repo.getItem("gh:t/topical/.claude/skills/x")).toMatchObject({ status: "active" });
      expect(await repo.getItem("gh:c/root/.claude/skills/y")).toMatchObject({ status: "active" });
    });

    it("IQ-6: an app skill listed before is kept until the judgement, then unlisted as app-skill, and listed again if the repo becomes a collection", async () => {
      const gh = new RefreshingGitHub({ "app/repo": { commit: "a1", files: { "skills/s/SKILL.md": skill("s", "S") }, meta: { stars: 10 } } });
      await crawl(deps(gh));
      const id = "gh:app/repo/skills/s";
      expect(await repo.getItem(id)).toMatchObject({ status: "active" });
      // The repo moves its skill out of skills/: no longer a collection.
      const moved = { ".claude/skills/s/SKILL.md": skill("s", "S") };
      gh.repos["app/repo"] = { ...gh.repos["app/repo"]!, commit: "a2", files: moved };
      clock += 6 * 3600_000;
      await crawl(deps(gh));
      expect(await repo.getItem(id)).toMatchObject({ status: "missing" });
      const movedId = "gh:app/repo/.claude/skills/s";
      expect(await repo.getItem(movedId)).toBeNull();

      // A listed app skill (from before the rules) waits for the judgement.
      await repo.upsertItem({ id: movedId, kind: "skill", name: "s", description: "S", repo: "app/repo", path: ".claude/skills/s", sources: [movedId], firstSeen: iso(clock), status: "active" });
      const state = JSON.parse((await repo.getCrawlState("repo:app/repo"))!.cursor!);
      state.locations[movedId] = { item: movedId };
      await repo.putCrawlState({ key: "repo:app/repo", cursor: JSON.stringify(state), updatedAt: iso(clock) });
      gh.repos["app/repo"] = { ...gh.repos["app/repo"]!, commit: "a3" };
      clock += 6 * 3600_000;
      await crawl(deps(gh));
      expect(await repo.getItem(movedId)).toMatchObject({ status: "active" });
      await markJudged();
      gh.repos["app/repo"] = { ...gh.repos["app/repo"]!, commit: "a4" };
      clock += 6 * 3600_000;
      const report = await crawl(deps(gh));
      expect(await repo.getItem(movedId)).toMatchObject({ status: "delisted", delistReason: "app-skill" });
      expect(report.quality?.unlisted).toEqual({ "app-skill": 1 });
      expect((await events()).at(-1)).toMatchObject({ type: "delisted", itemId: movedId, reason: "app-skill" });

      // Adding a root SKILL.md makes it a collection: the skill is listed again.
      gh.repos["app/repo"] = { ...gh.repos["app/repo"]!, commit: "a5", files: { ...moved, "SKILL.md": skill("root", "Root") } };
      clock += 6 * 3600_000;
      await crawl(deps(gh));
      expect(await repo.getItem(movedId)).toMatchObject({ status: "active" });
    });

    it("IQ-7: lists no SKILL.md under a test, fixture or dependency folder", async () => {
      const files: Record<string, string> = { "skills/real/SKILL.md": skill("real", "R") };
      for (const dir of ["node_modules/x", "test/a", "tests/b", "src/__tests__/c", "fixtures/d", "pkg/__fixtures__/e", "testdata/f"]) files[`${dir}/SKILL.md`] = skill("t", "T");
      const gh = new RefreshingGitHub({ "o/c": { commit: "a1", files, meta: { stars: 10 } } });
      const report = await crawl(deps(gh));
      expect(await repo.getItem("gh:o/c/skills/real")).toMatchObject({ status: "active" });
      expect(report.skipped["skip:test-folder"]).toBe(7);
      expect(await repo.searchItems({ limit: 50, offset: 0 })).toMatchObject({ total: 1 });
    });

    it("IQ-8, IQ-11: unlists an archived repo's items as archived, and lists them again when it is unarchived", async () => {
      const gh = new RefreshingGitHub({ "o/arch": { commit: "a1", files: PDF, meta: { stars: 50 } } });
      await crawl(deps(gh));
      gh.repos["o/arch"]!.meta = { stars: 50, archived: true };
      clock += 6 * 3600_000;
      // Before the one-time judgement nothing listed is unlisted.
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/arch/skills/pdf")).toMatchObject({ status: "active" });
      await markJudged();
      clock += 6 * 3600_000;
      const report = await crawl(deps(gh));
      expect(await repo.getItem("gh:o/arch/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "archived" });
      expect(report.quality?.unlisted).toEqual({ archived: 1 });
      expect(await repo.latestVersion("gh:o/arch/skills/pdf")).not.toBeNull();
      gh.repos["o/arch"]!.meta = { stars: 50, archived: false };
      clock += 6 * 3600_000;
      gh.calls = [];
      await crawl(deps(gh));
      expect(gh.calls).toContain("archive o/arch");
      expect(await repo.getItem("gh:o/arch/skills/pdf")).toMatchObject({ status: "active" });
    });

    it("IQ-8: the walk itself unlists an archived repo without fetching it", async () => {
      const gh = new FakeGitHub({ "o/arch": { commit: "a1", files: PDF, meta: { stars: 50 } } });
      await crawl(deps(gh));
      await markJudged();
      gh.repos["o/arch"] = { ...gh.repos["o/arch"]!, commit: "a2", meta: { stars: 50, archived: true } };
      gh.calls = [];
      await crawl(deps(gh));
      expect(gh.calls).not.toContain("archive o/arch");
      expect(await repo.getItem("gh:o/arch/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "archived" });
    });

    it("IQ-9: lists an MCP entry with no GitHub repo; one with a repo follows the bar", async () => {
      await checkedRepo("good/srv", 10);
      await checkedRepo("weak/srv", 1, { pushedAt: OLD_PUSH });
      // As the run that checked them did; the registry is read before this run's own check.
      await repo.judgeCandidates(iso(clock), false);
      const fetch = mcpFetch([
        {
          servers: [
            { server: { name: "io.x/norepo", description: "n" } },
            mcpServer("io.github.good/srv", "g"),
            mcpServer("io.github.weak/srv", "w"),
            mcpServer("io.github.new/srv", "fresh"),
          ],
        },
      ]);
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await repo.getItem("mcp:io.x/norepo")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:io.github.good/srv")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:io.github.weak/srv")).toMatchObject({ status: "delisted", delistReason: "below-bar" });
      // A repo seen for the first time waits for its check, unlisted; it is now a watched candidate, never walked.
      expect(await repo.getItem("mcp:io.github.new/srv")).toMatchObject({ status: "delisted" });
      expect(await repo.getCandidate("new/srv")).toMatchObject({ source: "mcp" });
      expect((await repo.pendingCandidates(CRAWL_RULES, 100, iso(clock), 0)).map((c) => c.name)).not.toContain("new/srv");
      expect((await events()).map((e) => [e.type, e.itemId])).toEqual([["new-item", "mcp:io.x/norepo"], ["new-item", "mcp:io.github.good/srv"]]);

      // Its check finds it meets the bar: listed, with its new-item event.
      await checkedRepo("new/srv", 7);
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await repo.getItem("mcp:io.github.new/srv")).toMatchObject({ status: "active" });
      expect((await events()).map((e) => e.itemId)).toContain("mcp:io.github.new/srv");
    });

    it("IQ-9: an MCP entry stored unlisted for having no repo is listed again, and the judged index keeps it", async () => {
      const fetch = mcpFetch([{ servers: [{ server: { name: "io.x/norepo", description: "n" } }] }]);
      await repo.upsertItem({ id: "mcp:io.x/norepo", kind: "mcp-server", name: "io.x/norepo", description: "n", sources: ["mcp-registry"], firstSeen: iso(clock), status: "delisted", delistReason: "no-repo" });
      await markJudged();
      const report = await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await repo.getItem("mcp:io.x/norepo")).toMatchObject({ status: "active" });
      expect(report.quality?.unlisted).toEqual({});
    });

    it("IQ-10, IQ-11: a listed repo below the bar stays listed until 180 days without a push, then is unlisted as quiet and listed again when it recovers", async () => {
      const gh = new RefreshingGitHub({ "o/q": { commit: "a1", files: PDF, meta: { stars: 1, pushedAt: iso(clock - DAY) } } });
      await markJudged();
      await crawl(deps(gh));
      const id = "gh:o/q/skills/pdf";
      expect(await repo.getItem(id)).toMatchObject({ status: "active" });
      // No longer young, but pushed within 180 days: still listed, and still walked.
      clock += 100 * DAY;
      await crawl(deps(gh));
      expect(await repo.getItem(id)).toMatchObject({ status: "active" });
      expect(await repo.getCandidate("o/q")).not.toHaveProperty("watch");
      clock += 90 * DAY;
      gh.calls = [];
      const report = await crawl(deps(gh));
      expect(await repo.getItem(id)).toMatchObject({ status: "delisted", delistReason: "quiet" });
      expect(await repo.getCandidate("o/q")).toMatchObject({ watch: "quiet" });
      expect(report.quality).toMatchObject({ unlisted: { quiet: 1 }, reposWatched: 1 });
      expect(gh.calls).toEqual([]);
      expect(await repo.latestVersion(id)).not.toBeNull();

      // Still quiet next run: not walked, nothing more unlisted.
      clock += 6 * 3600_000;
      expect((await crawl(deps(gh))).quality?.unlisted).toEqual({});

      gh.repos["o/q"] = { ...gh.repos["o/q"]!, commit: "a2", meta: { stars: 1, pushedAt: iso(clock) } };
      clock += 6 * 3600_000;
      await repo.addCandidates([], "seed", iso(clock));
      // A push alone does not lift it: it was first seen long ago.
      await crawl(deps(gh));
      expect(await repo.getItem(id)).toMatchObject({ status: "delisted", delistReason: "quiet" });
      gh.repos["o/q"]!.meta = { stars: 3, pushedAt: iso(clock) };
      clock += 6 * 3600_000;
      const back = await crawl(deps(gh));
      expect(await repo.getItem(id)).toMatchObject({ status: "active" });
      expect(back.quality).toMatchObject({ reposPromoted: 1, reposListed: 1 });
    });

    it("IQ-11: opt-out and operator delistings stay when the repo meets the bar again", async () => {
      const gh = new RefreshingGitHub({
        "o/op": { commit: "a1", files: { "skills/a/SKILL.md": skill("a", "A"), "skills/b/SKILL.md": skill("b", "B") }, meta: { stars: 1, pushedAt: iso(clock - DAY) } },
        "o/out": { commit: "b1", files: PDF, meta: { stars: 1, pushedAt: iso(clock - DAY) } },
      });
      await markJudged();
      await crawl(deps(gh));
      await runAdmin(["delist", "gh:o/op/skills/a", "--reason", "spam"], repo, () => new Date(clock));
      gh.repos["o/out"] = { ...gh.repos["o/out"]!, commit: "b2", files: { ...PDF, ".harness-noindex": "" } };
      clock += 3600_000;
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/out/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "noindex" });
      clock += 200 * DAY;
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/op/skills/b")).toMatchObject({ status: "delisted", delistReason: "quiet" });
      for (const r of ["o/op", "o/out"]) gh.repos[r]!.meta = { stars: 9, pushedAt: iso(clock) };
      clock += 6 * 3600_000;
      await crawl(deps(gh));
      expect(await repo.getItem("gh:o/op/skills/b")).toMatchObject({ status: "active" });
      expect(await repo.getItem("gh:o/op/skills/a")).toMatchObject({ status: "delisted", delistReason: "spam" });
      expect(await repo.getItem("gh:o/out/skills/pdf")).toMatchObject({ status: "delisted", delistReason: "noindex" });
    });

    it("IQ-12: judges every existing item once; a dry run counts by reason and changes nothing", async () => {
      const now = clock;
      const longAgo = iso(now - 400 * DAY);
      const fixture: Array<{ id: string; kind: Item["kind"]; repo?: string; path?: string; stars?: number; lastActivity?: string; firstSeen?: string; install?: Item["install"] }> = [
        { id: "gh:star/repo", kind: "plugin", repo: "star/repo", stars: 40, lastActivity: OLD_PUSH },
        { id: "gh:young/repo", kind: "skill", repo: "young/repo", stars: 0, lastActivity: iso(now - DAY), firstSeen: iso(now - 5 * DAY) },
        { id: "gh:quiet/repo/skills/q", kind: "skill", repo: "quiet/repo", path: "skills/q", stars: 1, lastActivity: iso(now - 200 * DAY) },
        { id: "gh:prev/repo/skills/p", kind: "skill", repo: "prev/repo", path: "skills/p", stars: 1, lastActivity: iso(now - 200 * DAY) },
        { id: "gh:low/repo/skills/l", kind: "skill", repo: "low/repo", path: "skills/l", stars: 2, lastActivity: iso(now - 90 * DAY) },
        { id: "gh:fork/repo/skills/pdf", kind: "skill", repo: "fork/repo", path: "skills/pdf", stars: 1, lastActivity: OLD_PUSH },
        { id: "gh:arch/repo", kind: "skill", repo: "arch/repo", stars: 90, lastActivity: OLD_PUSH },
        { id: "gh:app/repo/.claude/skills/x", kind: "skill", repo: "app/repo", path: ".claude/skills/x", stars: 13000, lastActivity: iso(now - DAY) },
        { id: "gh:app/repo/apps/y/skills/z", kind: "skill", repo: "app/repo", path: "apps/y/skills/z", stars: 13000, lastActivity: iso(now - DAY) },
        { id: "gh:app/repo/tools/p", kind: "plugin", repo: "app/repo", path: "tools/p", stars: 13000, lastActivity: iso(now - DAY) },
        { id: "gh:col/repo/skills/a", kind: "skill", repo: "col/repo", path: "skills/a", stars: 20, lastActivity: iso(now - DAY) },
        { id: "gh:col/repo/tests/fixtures/b", kind: "skill", repo: "col/repo", path: "tests/fixtures/b", stars: 20, lastActivity: iso(now - DAY) },
        { id: "gh:top/repo/.claude/skills/t", kind: "skill", repo: "top/repo", path: ".claude/skills/t", stars: 20, lastActivity: iso(now - DAY) },
        { id: "mcp:io.github.ok/srv", kind: "mcp-server", repo: "ok/srv" },
        { id: "mcp:io.github.weak/srv", kind: "mcp-server", repo: "weak/srv" },
        { id: "mcp:io.github.unseen/srv", kind: "mcp-server", repo: "unseen/srv" },
        { id: "mcp:io.x/none", kind: "mcp-server" },
      ];
      for (const f of fixture) {
        const { firstSeen, ...rest } = f;
        const install = rest.kind === "mcp-server" ? { install: { kind: "mcp" as const, remotes: [{ type: "streamable-http" as const, url: "https://mcp.example.com/mcp", headers: false }], packages: [] } } : {};
        await repo.upsertItem({ name: f.id, description: "", sources: [f.id], firstSeen: firstSeen ?? longAgo, status: "active", ...install, ...rest });
        if (f.repo && f.id.startsWith("gh:")) {
          await repo.addCandidates([f.repo], "known", firstSeen ?? longAgo);
          const key = `repo:${f.repo.toLowerCase()}`;
          const state = JSON.parse((await repo.getCrawlState(key))?.cursor ?? JSON.stringify({ name: f.repo, locations: {} }));
          state.locations[f.id] = { item: f.id };
          await repo.putCrawlState({ key, cursor: JSON.stringify(state), etag: '"e"', updatedAt: iso(now) });
        }
      }
      // What the batched check saw; the fork and the quiet and low repos it has not seen, so the items' own stars count.
      const seen = (name: string, stars: number, extra: Partial<RepoHead> = {}) =>
        repo.recordRefresh(new Map([[name, { head: null, stars, pushedAt: OLD_PUSH, ...extra }]]), iso(now));
      await seen("star/repo", 40);
      // Checked before migration 018: stars, but no push time stored.
      await repo.recordRefresh(new Map([["prev/repo", { head: null, stars: 1 }]]), iso(now));
      await seen("young/repo", 0, { pushedAt: iso(now - DAY) });
      await seen("arch/repo", 90, { archived: true });
      await seen("app/repo", 13000, { pushedAt: iso(now - DAY) });
      await seen("col/repo", 20);
      await seen("top/repo", 20, { topical: true });
      await checkedRepo("ok/srv", 5);
      await checkedRepo("weak/srv", 0, { pushedAt: iso(now - 90 * DAY) });
      await repo.addCandidates(["unseen/srv"], "mcp", iso(now));
      const before = await events();

      const dry = await runAdmin(["judge-index"], repo, () => new Date(now));
      const expected = {
        items: 17,
        unlisted: {
          "below-bar": { skill: 1, "mcp-server": 1 },
          quiet: { skill: 3 },
          archived: { skill: 1 },
          "app-skill": { skill: 2 },
          "test-folder": { skill: 1 },
        },
        mcpUnchecked: 1,
      };
      const report = await judgeIndex(repo, new Date(now), false);
      expect(report).toMatchObject({ ...expected, kept: 8, applied: false, repos: 10, reposWatched: 5 });
      expect(report.unlisted).toEqual(expected.unlisted);
      expect(dry).toContain("dry run, nothing changed");
      await expect(runAdmin(["judge-index", "--force"], repo)).rejects.toThrow("judge-index takes only --apply");
      expect(dry).toContain("quiet: 3 (skill 3)");
      expect(dry).toContain("app-skill: 2 (skill 2)");
      expect(await events()).toEqual(before);
      expect((await repo.countItemsByStatus()).active).toBe(17);
      expect(await repo.getCrawlState(JUDGED_KEY)).toBeNull();

      const applied = await judgeIndex(repo, new Date(now), true);
      expect(applied).toMatchObject({ ...expected, applied: true });
      expect(applied.unlisted).toEqual(expected.unlisted);
      const status = async (id: string) => {
        const i = (await repo.getItem(id))!;
        return i.status === "active" ? "active" : i.delistReason;
      };
      expect(Object.fromEntries(await Promise.all(fixture.map(async (f) => [f.id, await status(f.id)])))).toEqual({
        "gh:star/repo": "active",
        "gh:young/repo": "active",
        "gh:quiet/repo/skills/q": "quiet",
        "gh:prev/repo/skills/p": "quiet",
        "gh:low/repo/skills/l": "below-bar",
        "gh:fork/repo/skills/pdf": "quiet",
        "gh:arch/repo": "archived",
        "gh:app/repo/.claude/skills/x": "app-skill",
        "gh:app/repo/apps/y/skills/z": "app-skill",
        "gh:app/repo/tools/p": "active",
        "gh:col/repo/skills/a": "active",
        "gh:col/repo/tests/fixtures/b": "test-folder",
        "gh:top/repo/.claude/skills/t": "active",
        "mcp:io.github.ok/srv": "active",
        "mcp:io.github.weak/srv": "below-bar",
        "mcp:io.github.unseen/srv": "active",
        "mcp:io.x/none": "active",
      });
      expect((await events()).filter((e) => e.type === "delisted")).toHaveLength(9);
      expect(await repo.getCandidate("quiet/repo")).toMatchObject({ watch: "quiet" });
      expect(await repo.getCandidate("arch/repo")).toMatchObject({ watch: "archived" });
      expect((await repo.getCrawlState("repo:quiet/repo"))?.etag).toBeUndefined();
      expect(await repo.getCrawlState(JUDGED_KEY)).not.toBeNull();
      // Nothing is deleted.
      expect((await repo.countItemsByStatus()).delisted).toBe(9);

      // The crawl now keeps the watched repos unwalked.
      const pending = (await repo.pendingCandidates(CRAWL_RULES, 100, iso(now), 0)).map((c) => c.name);
      for (const r of ["quiet/repo", "low/repo", "fork/repo", "arch/repo"]) expect(pending).not.toContain(r);
    });

    it("IQ-13: reports per run the repos listed, watched and promoted, and the items unlisted by reason", async () => {
      const gh = new RefreshingGitHub({
        "o/a": { commit: "a1", files: PDF, meta: { stars: 9 } },
        "o/b": { commit: "b1", files: one("b"), meta: { stars: 0, pushedAt: OLD_PUSH } },
        "o/c": { commit: "c1", files: one("c"), meta: { stars: 0, pushedAt: OLD_PUSH } },
      });
      await markJudged();
      const first = await crawl(deps(gh));
      expect(first.quality).toEqual({ reposListed: 1, reposWatched: 2, reposPromoted: 0, unlisted: {} });
      gh.repos["o/b"]!.meta = { stars: 3, pushedAt: OLD_PUSH };
      gh.repos["o/a"]!.meta = { stars: 9, archived: true };
      clock += 6 * 3600_000;
      const second = await crawl(deps(gh));
      expect(second.quality).toEqual({ reposListed: 1, reposWatched: 2, reposPromoted: 1, unlisted: { archived: 1 } });
    });

    it("IQ-14: the bar's numbers live in one place, which both stores follow", async () => {
      const at = iso(clock);
      await repo.addCandidates(["o/ten"], "seed", at);
      await repo.recordRefresh(new Map([["o/ten", { head: null, stars: 10, pushedAt: OLD_PUSH }]]), at);
      const bar = BAR as { stars: number };
      const saved = bar.stars;
      try {
        bar.stars = 11;
        expect(meetsBar({ stars: 10 }, new Date(clock))).toBe(false);
        await repo.judgeCandidates(at, true);
        expect(await repo.getCandidate("o/ten")).toMatchObject({ watch: "below-bar" });
      } finally {
        bar.stars = saved;
      }
      await repo.judgeCandidates(at, true);
      expect(await repo.getCandidate("o/ten")).not.toHaveProperty("watch");
      const src = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
      const users = src.filter((f) => /\b(quietDays|youngDays)\b/.test(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")));
      expect(users.sort()).toEqual(["crawl/bar.ts", "postgres.ts"]);
    });

    it("both stores judge the same facts the same way", async () => {
      const now = new Date(clock);
      const cases: Array<{ stars: number; pushed: number; seen: number; archived?: boolean; listed?: boolean; previous?: BarReason }> = [];
      for (const stars of [0, 2, 3])
        for (const pushed of [10, 100, 200])
          for (const seen of [10, 100])
            for (const archived of [false, true])
              for (const listed of [false, true]) cases.push({ stars, pushed, seen, archived, listed });
      cases.push({ stars: 0, pushed: 200, seen: 300, previous: "quiet" }, { stars: 0, pushed: 10, seen: 300, previous: "archived" });
      for (const judgedNow of [true, false]) {
        const names = cases.map((_, i) => `j${judgedNow ? 1 : 0}/c${i}`);
        for (const [i, c] of cases.entries()) {
          await repo.addCandidates([names[i]!], "search", iso(clock - c.seen * DAY));
          await repo.recordRefresh(new Map([[names[i]!, { head: "h", stars: c.stars, pushedAt: iso(clock - c.pushed * DAY), archived: c.archived === true }]]), iso(clock));
          if (c.listed) await repo.markWalked(names[i]!, "h", CRAWL_RULES, iso(clock));
          if (c.previous) await repo.watchCandidate(names[i]!, c.previous);
        }
        await repo.judgeCandidates(iso(clock), judgedNow);
        for (const [i, c] of cases.entries()) {
          const facts = { stars: c.stars, pushedAt: iso(clock - c.pushed * DAY), firstSeen: iso(clock - c.seen * DAY), archived: c.archived === true };
          const want = verdict(facts, c.listed === true, judgedNow, now, c.previous);
          expect([names[i], (await repo.getCandidate(names[i]!))?.watch ?? null]).toEqual([names[i], want]);
        }
        // Forgotten before the next round, which judges every candidate again.
        await Promise.all(names.map((n) => repo.removeCandidate(n)));
      }
    });
  });

  describe("MCP registry", () => {
    // Entries whose repo meets the bar, so they are listed.
    const server = (name: string, description = `${name} server`) => mcpServer(name, description);
    beforeEach(async () => {
      for (const r of ["a/one", "a/two"]) await checkedRepo(r, 10);
    });

    it("dedupes ids across pages and marks dropped entries missing after a clean walk", async () => {
      const gh = new FakeGitHub({});
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one"), server("io.github.a/two")], next: "1" }, { servers: [server("io.github.a/one", "dup")] }]) }));
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ description: "io.github.a/one server", kind: "mcp-server", sources: ["mcp-registry"] });
      expect((await events()).map((e) => [e.type, e.itemId])).toEqual([["new-item", "mcp:io.github.a/one"], ["new-item", "mcp:io.github.a/two"]]);

      // Only a full walk marks entries missing, and the next is due a week later.
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one")] }]) }));
      expect(await repo.getItem("mcp:io.github.a/two")).toMatchObject({ status: "active" });
      clock += 7 * 86_400_000;
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one")] }]) }));
      expect(await repo.getItem("mcp:io.github.a/two")).toMatchObject({ status: "missing" });
      expect((await events()).map((e) => e.type)).toEqual(["new-item", "new-item", "missing"]);

      // Reappearing reuses the id.
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one"), server("io.github.a/two")] }]) }));
      expect(await repo.getItem("mcp:io.github.a/two")).toMatchObject({ status: "active" });
      expect(await events()).toHaveLength(3);
    });

    const deleted = (name: string, message?: string) => ({
      ...server(name),
      _meta: { "io.modelcontextprotocol.registry/official": { status: "deleted", statusChangedAt: "2026-12-10T00:00:00Z", ...(message ? { statusMessage: message } : {}) } },
    });
    const withPackage = (name: string, pkg: string, version = "1.0.0") => mcpServer(name, `${name} server`, { packages: [{ registryType: "npm", identifier: pkg, version, environmentVariables: [] }] });

    it("WALK: a full walk resumes from its cursor in the next run and reads to the end", async () => {
      const pages = [0, 1, 2].map((i) => ({ servers: [server(`io.github.a/p${i}`)], ...(i < 2 ? { next: String(i + 1) } : {}) }));
      for (let i = 0; i < 3; i++) await checkedRepo(`a/p${i}`, 10);
      // Each stored entry moves the clock 150 s of the step's 250 s: it ends after page two.
      const ticking = new Proxy(crawlRepo, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop === "upsertItem") return async (item: unknown) => { const out = await (value as Function).call(target, item); clock += 150_000; return out; };
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const urls: string[] = [];
      const first = await crawl(deps(new FakeGitHub({}), { repo: ticking, fetch: mcpFetch(pages, { urls }), deadlineMs: 1_000_000 }));
      expect(first.mcp).toEqual({ entries: 2, fullDone: false });
      expect(await repo.getItem("mcp:io.github.a/p2")).toBeNull();
      urls.length = 0;
      const second = await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch(pages, { urls }) }));
      expect(await repo.getItem("mcp:io.github.a/p2")).toMatchObject({ status: "active" });
      expect(second.mcp?.fullDone).toBe(true);
      // The first run finished page two and stopped: the second reads what changed, then resumes the full walk at page three.
      expect(urls.some((u) => u.includes("updated_since="))).toBe(true);
      expect(urls.filter((u) => u.includes("include_deleted=true")).map((u) => new URL(u).searchParams.get("cursor"))).toEqual(["2"]);
    });

    it("gives a server its repo's stars, and keeps them when the registry entry is read again", async () => {
      await checkedRepo("a/one", 40);
      const pages = [{ servers: [server("io.github.a/one")] }];
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch(pages) }));
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ stars: 40, lastActivity: DEFAULT_PUSHED });
      // The second read stores the entry before the stars are copied again, so a crawl cut short does not lose them.
      const spied = new Proxy(crawlRepo, { get: (t, k, r) => (k === "copyRepoFacts" ? async () => 0 : typeof Reflect.get(t, k, r) === "function" ? (Reflect.get(t, k, r) as Function).bind(t) : Reflect.get(t, k, r)) });
      await crawl(deps(new FakeGitHub({}), { repo: spied, fetch: mcpFetch(pages) }));
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ stars: 40 });
    });

    it("WALK: between full walks, a run reads only entries changed since the last one", async () => {
      const urls: string[] = [];
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch([{ servers: [server("io.github.a/one")] }], { urls }) }));
      expect(urls).toHaveLength(1);
      expect(new URL(urls[0]!).searchParams.get("include_deleted")).toBe("true");
      const firstRun = clock;
      clock += 6 * 3_600_000;
      urls.length = 0;
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch([{ servers: [server("io.github.a/one")] }], { urls }) }));
      expect(urls).toHaveLength(1);
      // Seven hours before the last run began: entries the run before first saw are read again.
      expect(new URL(urls[0]!).searchParams.get("updated_since")).toBe(new Date(firstRun - 7 * 3_600_000).toISOString());
    });

    it("SR-20: an entry the registry deleted is unlisted as missing and not blocked", async () => {
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch([{ servers: [server("io.github.a/one"), server("io.github.a/two")] }]) }));
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch([{ servers: [server("io.github.a/one"), deleted("io.github.a/two", "Renamed to io.github.a/three"), deleted("io.github.a/never")] }]) }));
      expect(await repo.getItem("mcp:io.github.a/two")).toMatchObject({ status: "missing" });
      expect(await repo.getItem("mcp:io.github.a/never")).toBeNull();
      expect(await repo.blocklist()).toEqual([]);
    });

    it("SR-20: an entry whose package OSV lists as malware is blocked once, with the advisory as the reason", async () => {
      await checkedRepo("a/bad", 10);
      const fetch = mcpFetch([{ servers: [withPackage("io.github.a/bad", "evil-pkg"), withPackage("io.github.a/one", "fine-pkg")] }], { malware: { "npm/evil-pkg": ["MAL-2026-1234"] } });
      const report = await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(report.skipped["upstream:blocked"]).toBe(1);
      expect(await repo.blocklist()).toEqual([{ itemId: "mcp:io.github.a/bad", reason: "Package evil-pkg 1.0.0 (npm) is listed as malware by OSV: MAL-2026-1234", at: new Date(clock).toISOString() }]);
      expect((await events()).filter((e) => e.type === "blocked").map((e) => e.itemId)).toEqual(["mcp:io.github.a/bad"]);
      // Unlisted for good and never announced; the clean one is listed.
      expect(await repo.getItem("mcp:io.github.a/bad")).toMatchObject({ status: "delisted", delistReason: "malware" });
      expect((await events()).filter((e) => e.type === "new-item").map((e) => e.itemId)).toEqual(["mcp:io.github.a/one"]);
      // The next run finds it blocked already: no second entry or event.
      clock += 3_600_000;
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect((await events()).filter((e) => e.type === "blocked")).toHaveLength(1);
      expect((await repo.blocklist())[0]!.at).toBe(new Date(clock - 3_600_000).toISOString());
      expect(await repo.getItem("mcp:io.github.a/bad")).toMatchObject({ status: "delisted", delistReason: "malware" });
    });

    it("SR-20: an OSV failure stops at that page, which the next run reads and checks again", async () => {
      const pages = [{ servers: [withPackage("io.github.a/one", "evil-pkg")] }];
      const report = await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch(pages, { malware: { "npm/evil-pkg": ["MAL-2026-1"] }, osvDown: true }) }));
      expect(report.skipped["osv:error"]).toBeGreaterThanOrEqual(1);
      expect(await repo.getItem("mcp:io.github.a/one")).toBeNull();
      clock += 3_600_000;
      await crawl(deps(new FakeGitHub({}), { fetch: mcpFetch(pages, { malware: { "npm/evil-pkg": ["MAL-2026-1"] } }) }));
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ status: "delisted", delistReason: "malware" });
      expect(await repo.blocklist()).toHaveLength(1);
    });

    it("SR-20: a package with no version is not checked", async () => {
      const fetch = mcpFetch([{ servers: [mcpServer("io.github.a/one", "x", { packages: [{ registryType: "npm", identifier: "evil-pkg", environmentVariables: [] }] })] }], { malware: { "npm/evil-pkg": ["MAL-2026-1"] } });
      await crawl(deps(new FakeGitHub({}), { fetch }));
      expect(await repo.blocklist()).toEqual([]);
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ status: "active" });
    });

    it("WALK: an entry seen only in an earlier run of a full walk is not marked missing when it finishes", async () => {
      for (const r of ["a/p0", "a/p1"]) await checkedRepo(r, 10);
      const pages = [{ servers: [server("io.github.a/p0")], next: "1" }, { servers: [server("io.github.a/p1")] }];
      // First run: one stored entry uses the whole run, so only page one is read.
      const ticking = new Proxy(crawlRepo, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop === "upsertItem") return async (item: unknown) => { const out = await (value as Function).call(target, item); clock += 1_200_000; return out; };
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const first = await crawl(deps(new FakeGitHub({}), { repo: ticking, fetch: mcpFetch(pages), deadlineMs: 1_000_000 }));
      expect(first.mcp?.fullDone).toBe(false);
      // Second run: nothing changed, and the full walk resumes at page two and finishes.
      const changedNone = mcpFetch([{ servers: [] }]);
      const full = mcpFetch(pages);
      const split = ((input: string | URL | Request, init?: RequestInit) =>
        new URL(String(input)).searchParams.has("updated_since") ? changedNone(input, init) : full(input, init)) as typeof fetch;
      const second = await crawl(deps(new FakeGitHub({}), { fetch: split }));
      expect(second.mcp?.fullDone).toBe(true);
      expect(await repo.getItem("mcp:io.github.a/p0")).toMatchObject({ status: "active" });
      expect(await repo.getItem("mcp:io.github.a/p1")).toMatchObject({ status: "active" });
    });

    it("does not mark missing when a page skipped entries or the walk failed", async () => {
      const gh = new FakeGitHub({});
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one"), server("io.github.a/two")] }]) }));
      clock += 7 * 86_400_000;
      await crawl(deps(gh, { fetch: mcpFetch([{ servers: [server("io.github.a/one"), { server: { name: 5 } }] }]) }));
      expect(await repo.getItem("mcp:io.github.a/two")).toMatchObject({ status: "active" });

      const failing = (async () => new Response("no", { status: 503 })) as typeof fetch;
      const report = await crawl(deps(gh, { fetch: failing }));
      expect(await repo.getItem("mcp:io.github.a/one")).toMatchObject({ status: "active" });
      expect(report.skipped["mcp:error"]).toBe(1);
    });
  });
});

describe("licenseAllowsExcerpt", () => {
  it("allows only the listed SPDX ids", () => {
    for (const id of ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "CC0-1.0", "CC-BY-4.0", "Unlicense", "MPL-2.0"]) {
      expect(licenseAllowsExcerpt(id)).toBe(true);
    }
    for (const id of [undefined, "", "NOASSERTION", "GPL-3.0", "mit", "CC-BY-NC-4.0"]) {
      expect(licenseAllowsExcerpt(id)).toBe(false);
    }
  });
});

describe("MemoryBlobStore", () => {
  it("is write-once per key", async () => {
    const b = new MemoryBlobStore();
    await b.putImmutable("k", enc.encode("a"), "application/gzip");
    await b.putImmutable("k", enc.encode("a"), "application/gzip");
    await expect(b.putImmutable("k", enc.encode("b"), "application/gzip")).rejects.toThrow(/collision/);
    expect(new TextDecoder().decode((await b.get("k"))!)).toBe("a");
    expect(await b.get("missing")).toBeNull();
  });
});

function dayOf(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
}
