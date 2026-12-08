import { extractRepoArchive, DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, type Caps, type ExtractedFile, type RepoBounds } from "./archive.js";
import type { BlobStore } from "./blobs.js";
import { ArchiveTooLarge, RateLimited, type GitHubApi, type RepoMeta } from "./github.js";
import { licenseAllowsExcerpt } from "./licenses.js";
import type { IndexRepository } from "./repository.js";
import { REPO_RE } from "./sources/common.js";
import { cleanText } from "./text.js";
import { findItemsInRepo, loadSeeds } from "./sources/index.js";
import type { Item } from "./types.js";
import { planItem, type PlannedItem } from "./crawl/items.js";
import { crawlMcp } from "./crawl/mcp.js";
import { addSource, clearEtag, delist, markMissing, NOINDEX, releaseCopies, removeSource, revivedStatus } from "./crawl/ops.js";
import { packFiles } from "./crawl/pack.js";
import { readJson, writeState, type Location, type RepoState } from "./crawl/state.js";

export const SEARCH_QUERIES = ["filename:marketplace.json path:.claude-plugin", "filename:SKILL.md"];
export const MAX_SEARCH_PAGES = 10;
export const ITEM_TIMEOUT_MS = 120_000;
const NOINDEX_FILE = ".harness-noindex";

export interface CrawlDeps {
  repo: IndexRepository;
  github: GitHubApi;
  blobs: BlobStore;
  fetch: typeof fetch;
  now: () => Date;
  /** Run budget in milliseconds, measured with `now()` from the start of the run. */
  deadlineMs: number;
  /** Defaults to seeds.json. */
  seeds?: string[];
  /** Defaults to SEARCH_QUERIES. */
  searchQueries?: string[];
  /** Per-item caps. Defaults to DEFAULT_CAPS. */
  caps?: Caps;
  /** Whole-repo extraction bounds. Defaults to DEFAULT_REPO_BOUNDS. */
  repoBounds?: RepoBounds;
  /** Per-repo wall-clock for fetch, extraction and item processing. Defaults to 120 s. */
  itemTimeoutMs?: number;
  /** Run-level abort; treated like the deadline. */
  signal?: AbortSignal;
}

export type StopReason = "rate-limit" | "deadline" | "paused";

export interface CrawlReport {
  reposChecked: number;
  reposChanged: number;
  versionsAdded: number;
  skipped: Record<string, number>;
  githubCalls: number;
  stoppedEarly?: StopReason;
  durationMs: number;
}

class Stop extends Error {
  constructor(readonly reason: "rate-limit" | "deadline") {
    super(`crawl stopped: ${reason}`);
  }
}

class ItemTimeout extends Error {}

/**
 * Runs `fn` under a wall-clock limit. The signal it gets aborts at the limit (or
 * when the run is aborted); the race makes the limit hold even if `fn` ignores it.
 */
async function withDeadline<T>(ms: number, outer: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timedOut = false;
  let fail!: (e: Error) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => {});
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort(new ItemTimeout());
    fail(new ItemTimeout());
  }, ms);
  const onOuter = () => {
    ctl.abort(new Stop("deadline"));
    fail(new Stop("deadline"));
  };
  if (outer?.aborted) onOuter();
  else outer?.addEventListener("abort", onOuter, { once: true });
  try {
    return await Promise.race([fn(ctl.signal), failed]);
  } catch (e) {
    if (outer?.aborted) throw new Stop("deadline");
    if (timedOut) throw new ItemTimeout();
    throw e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuter);
  }
}

function reportKey(reason: string): string {
  if (reason.startsWith("cap:")) return reason;
  const i = reason.indexOf(":");
  return i < 0 ? reason : reason.slice(0, i);
}

type Fetched =
  | { ok: true; meta: RepoMeta; files: ExtractedFile[]; plans: PlannedItem[]; referencedRepos: string[]; noindex: boolean; errors: string[] }
  | { ok: false; reason: string; retry: boolean };

class Crawler {
  readonly queue: string[] = [];
  readonly queued = new Set<string>();
  discovered: string[] = [];
  next = 0;

  constructor(
    readonly deps: CrawlDeps,
    readonly report: CrawlReport,
    readonly started: number,
  ) {}

  get repo(): IndexRepository {
    return this.deps.repo;
  }

  at(): string {
    return this.deps.now().toISOString();
  }

  count(key: string, n = 1): void {
    this.report.skipped[key] = (this.report.skipped[key] ?? 0) + n;
  }

  deadlineHit(): boolean {
    return this.deps.now().getTime() - this.started >= this.deps.deadlineMs || this.deps.signal?.aborted === true;
  }

  /** Queues a repo once per run (case-insensitive). Returns true when newly queued. */
  enqueue(name: string): boolean {
    if (!REPO_RE.test(name)) return false;
    const key = name.toLowerCase();
    if (this.queued.has(key)) return false;
    this.queued.add(key);
    this.queue.push(name);
    return true;
  }

  /** Remembers a repo found by reference or search, so later runs re-check it. */
  async discover(name: string): Promise<boolean> {
    if (!this.enqueue(name)) return false;
    if (!this.discovered.some((d) => d.toLowerCase() === name.toLowerCase())) {
      this.discovered.push(name);
      await writeState(this.repo, "repos:discovered", this.at(), { cursor: JSON.stringify(this.discovered) });
    }
    return true;
  }

  async savePosition(name: string | undefined): Promise<void> {
    await writeState(this.repo, "crawl:position", this.at(), name ? { cursor: name.toLowerCase() } : {});
  }

  /** Processes the queue to its end; on a stop, records where to resume. */
  async drain(): Promise<void> {
    while (this.next < this.queue.length) {
      const name = this.queue[this.next];
      try {
        if (this.deadlineHit()) throw new Stop("deadline");
        await this.processRepo(name);
      } catch (e) {
        if (e instanceof Stop) {
          await this.savePosition(name);
          throw e;
        }
        // One repo's failure (a rejected write, a bug on hostile input) must not stall the crawl:
        // its etag was not advanced, so the next run retries it. Only a Stop ends the run.
        this.count("error:db");
      }
      this.next++;
    }
  }

  async walkRepos(): Promise<void> {
    this.discovered = (await readJson<string[]>(this.repo, "repos:discovered")).value?.filter((r) => typeof r === "string") ?? [];
    const initial: string[] = [];
    const keys = new Set<string>();
    for (const r of [...(this.deps.seeds ?? loadSeeds()), ...this.discovered]) {
      if (!REPO_RE.test(r) || keys.has(r.toLowerCase())) continue;
      keys.add(r.toLowerCase());
      initial.push(r);
    }
    const position = (await this.repo.getCrawlState("crawl:position"))?.cursor;
    const start = position ? initial.findIndex((r) => r.toLowerCase() === position) : -1;
    const ordered = start > 0 ? [...initial.slice(start), ...initial.slice(0, start)] : initial;
    for (const r of ordered) this.enqueue(r);
    await this.drain();
    await this.savePosition(undefined);
  }

  async walkSearch(): Promise<void> {
    for (const query of this.deps.searchQueries ?? SEARCH_QUERIES) {
      const key = `search:${query}`;
      const saved = Number((await this.repo.getCrawlState(key))?.cursor);
      let page = Number.isInteger(saved) && saved >= 1 && saved <= MAX_SEARCH_PAGES ? saved : 1;
      for (; page <= MAX_SEARCH_PAGES; page++) {
        let repos: string[];
        try {
          if (this.deadlineHit()) throw new Stop("deadline");
          try {
            repos = await this.deps.github.searchCode(query, page);
          } catch (e) {
            if (e instanceof RateLimited) throw new Stop("rate-limit");
            this.count("error:search");
            break;
          }
          for (const r of repos) await this.discover(r);
          await this.drain();
        } catch (e) {
          if (e instanceof Stop) await writeState(this.repo, key, this.at(), { cursor: String(page) });
          throw e;
        }
        if (repos.length === 0) break;
        await writeState(this.repo, key, this.at(), { cursor: String(page + 1) });
      }
      await writeState(this.repo, key, this.at(), { cursor: "1" });
    }
  }

  async fetchRepo(name: string, commit: string, signal: AbortSignal): Promise<Fetched> {
    const meta = await this.deps.github.repoMeta(name);
    let tgz: Uint8Array;
    try {
      tgz = await this.deps.github.archive(name, commit, signal);
    } catch (e) {
      if (e instanceof ArchiveTooLarge) return { ok: false, reason: "cap:archive", retry: false };
      throw e;
    }
    const extracted = await extractRepoArchive(tgz, this.deps.repoBounds ?? DEFAULT_REPO_BOUNDS);
    if (!extracted.ok) return { ok: false, reason: extracted.reason, retry: false };
    const found = findItemsInRepo(name, extracted.files);
    // The opt-out counts even when the marker is a link or too large to keep.
    const noindex =
      found.noindex || extracted.large.some((f) => f.path === NOINDEX_FILE) || extracted.links.some((l) => l.path === NOINDEX_FILE);
    const licensed = licenseAllowsExcerpt(meta.license);
    const plans: PlannedItem[] = [];
    const locs = new Set<string>();
    if (!noindex) {
      for (const d of found.items) {
        const plan = planItem(name, d, licensed, extracted, this.deps.caps ?? DEFAULT_CAPS);
        if (locs.has(plan.loc)) continue;
        locs.add(plan.loc);
        plans.push(plan);
      }
    }
    return { ok: true, meta, files: extracted.files, plans, referencedRepos: found.referencedRepos, noindex, errors: found.errors };
  }

  async processRepo(requested: string): Promise<void> {
    const key = `repo:${requested.toLowerCase()}`;
    const prev = await this.repo.getCrawlState(key);
    const { value } = await readJson<RepoState>(this.repo, key);
    const state: RepoState = value && typeof value.name === "string" && value.locations ? value : { name: requested, locations: {} };
    const name = state.name;
    const save = (etag: string | undefined, locations: Record<string, Location>) =>
      writeState(this.repo, key, this.at(), { cursor: JSON.stringify({ name, locations } satisfies RepoState), ...(etag ? { etag } : {}) });

    let fetched: Fetched;
    let head;
    try {
      try {
        head = await this.deps.github.headCommit(name, prev?.etag);
      } catch (e) {
        if (e instanceof RateLimited) throw e;
        this.count("error:github");
        return;
      }
      this.report.reposChecked++;
      if (head.status === "unchanged") return;
      if (head.status === "gone") {
        for (const [loc, l] of Object.entries(state.locations)) {
          if (l.item === loc) await this.primaryMissing(loc, this.at());
          else await removeSource(this.repo, l.item, loc);
        }
        // Keep the locations so a repo that comes back revives its items; drop the etag so it is re-checked in full.
        await save(undefined, state.locations);
        return;
      }
      this.report.reposChanged++;
      const commit = head.commit;
      try {
        fetched = await withDeadline(this.deps.itemTimeoutMs ?? ITEM_TIMEOUT_MS, this.deps.signal, (signal) => this.fetchRepo(name, commit, signal));
      } catch (e) {
        if (e instanceof ItemTimeout) fetched = { ok: false, reason: "cap:timeout", retry: true };
        else if (e instanceof RateLimited || e instanceof Stop) throw e;
        else fetched = { ok: false, reason: "error:github", retry: true };
      }
    } catch (e) {
      if (e instanceof RateLimited) throw new Stop("rate-limit");
      throw e;
    }

    // Writes only from here on: nothing below calls GitHub, so a stop never leaves a partial version.
    const at = this.at();
    if (!fetched.ok) {
      this.count(reportKey(fetched.reason));
      if (fetched.retry) {
        // Transient (timeout, GitHub error): nothing durable; the old etag makes the next run retry this commit.
        await save(prev?.etag, state.locations);
        return;
      }
      // A deterministic repo-level failure: no version for this commit. The reason is kept on the
      // repo (durable even for a repo with no items yet) and on each of its items.
      await writeState(this.repo, `repo-skip:${name.toLowerCase()}`, at, {
        cursor: JSON.stringify({ reason: cleanText(fetched.reason), commit: head.commit, at }),
      });
      for (const [loc, l] of Object.entries(state.locations)) {
        if (l.item !== loc) continue;
        const item = await this.repo.getItem(loc);
        if (item) await this.repo.upsertItem({ ...item, lastSkip: { reason: cleanText(fetched.reason), commit: head.commit, at } });
      }
      await save(head.etag, state.locations);
      return;
    }

    if ((await this.repo.getCrawlState(`repo-skip:${name.toLowerCase()}`))?.cursor) {
      await writeState(this.repo, `repo-skip:${name.toLowerCase()}`, at, {});
    }
    for (const err of fetched.errors) this.count(reportKey(err));
    for (const r of fetched.referencedRepos) await this.addReferrer(r, name);

    if (fetched.noindex) {
      const kept: Record<string, Location> = {};
      for (const [loc, l] of Object.entries(state.locations)) {
        if (l.item === loc) {
          if (await delist(this.repo, loc, NOINDEX, at)) await this.releaseCopies(loc);
          kept[loc] = l;
        } else {
          await removeSource(this.repo, l.item, loc);
        }
      }
      await save(head.etag, kept);
      return;
    }

    const listedBy = ((await readJson<string[]>(this.repo, `referrers:${name.toLowerCase()}`)).value ?? []).map((m) => `listed-by:gh:${m}`);
    const locations: Record<string, Location> = {};
    for (const plan of fetched.plans) {
      locations[plan.loc] = await this.recordItem(plan, state.locations[plan.loc], fetched.meta, name, head.commit, at, listedBy);
    }
    for (const [loc, l] of Object.entries(state.locations)) {
      if (locations[loc]) continue;
      if (l.item === loc) await this.primaryMissing(loc, at);
      else await removeSource(this.repo, l.item, loc);
    }
    await save(head.etag, locations);
  }

  async primaryMissing(id: string, at: string): Promise<void> {
    if (await markMissing(this.repo, id, at)) await this.releaseCopies(id);
  }

  async releaseCopies(id: string): Promise<void> {
    await releaseCopies(this.repo, id, this.at());
  }

  async clearEtag(repoName: string): Promise<void> {
    await clearEtag(this.repo, repoName, this.at());
  }

  /** Records that marketplace `market` lists `target`, then queues `target`. A new listing makes `target` re-process once. */
  async addReferrer(target: string, market: string): Promise<void> {
    if (!REPO_RE.test(target)) return;
    const key = `referrers:${target.toLowerCase()}`;
    const list = (await readJson<string[]>(this.repo, key)).value ?? [];
    if (!list.some((m) => m.toLowerCase() === market.toLowerCase())) {
      list.push(market);
      await writeState(this.repo, key, this.at(), { cursor: JSON.stringify(list) });
      await this.clearEtag(target);
    }
    await this.discover(target);
  }

  async recordItem(
    plan: PlannedItem,
    prevLoc: Location | undefined,
    meta: RepoMeta,
    repoName: string,
    commit: string,
    at: string,
    listedBy: string[],
  ): Promise<Location> {
    if (plan.skip === "unsupported-path") {
      // No row for an id the API and admin CLI cannot address: it could never be listed or delisted.
      this.count(reportKey(plan.skip));
      return prevLoc ?? { item: plan.loc };
    }
    const own = await this.repo.getItem(plan.loc);
    let canonical = plan.loc;
    if (!own && plan.skip === undefined) {
      const target = (await this.repo.getCrawlState(`digest:${plan.digest}`))?.cursor;
      if (target && target !== plan.loc && (await this.repo.getItem(target))?.status === "active") canonical = target;
    }
    if (prevLoc && prevLoc.item !== plan.loc && prevLoc.item !== canonical) await removeSource(this.repo, prevLoc.item, plan.loc);
    if (canonical !== plan.loc) {
      await addSource(this.repo, canonical, plan.loc);
      return { item: canonical };
    }

    // Events are decided from repo state, which is saved only after every write for the repo,
    // so a crash anywhere in between re-emits on the next run (at-least-once, never lost).
    const pendingKey = `pending-new:${plan.loc}`;
    const isNew = !own || (await this.repo.getCrawlState(pendingKey))?.cursor === "1";
    if (!own) await writeState(this.repo, pendingKey, at, { cursor: "1" });
    const latest = await this.repo.latestVersion(plan.loc);
    const lastInstalled = prevLoc?.item === plan.loc && prevLoc.installed !== undefined ? prevLoc.installed : latest?.installedDigest;

    const sources = own ? [...own.sources] : [];
    if (!sources.includes(plan.loc)) sources.unshift(plan.loc);
    for (const s of listedBy) if (!sources.includes(s)) sources.push(s);
    const item: Item = {
      id: plan.loc,
      kind: plan.kind,
      name: plan.name,
      description: plan.description,
      repo: repoName,
      ...(plan.path !== "" ? { path: plan.path } : {}),
      sources,
      ...(meta.license !== undefined ? { license: cleanText(meta.license) } : {}),
      stars: meta.stars,
      firstSeen: own?.firstSeen ?? at,
      lastActivity: meta.pushedAt,
      ...revivedStatus(own),
      ...(plan.excerpt !== undefined ? { excerpt: plan.excerpt } : {}),
    };

    if (plan.skip !== undefined) {
      // Over a per-item cap or holding a link: keep the item and say why, but record no version,
      // archive or scan. A new item keeps its pending-new marker, so its first good version
      // raises new-item.
      this.count(reportKey(plan.skip));
      await this.repo.upsertItem({ ...item, lastSkip: { reason: plan.skip, commit, at } });
      return { item: plan.loc, ...(prevLoc?.item === plan.loc && prevLoc.installed !== undefined ? { installed: prevLoc.installed } : {}) };
    }

    if (latest?.digest !== plan.digest) {
      // Archive and scan job first: a version row never exists without both.
      const archiveKey = `archives/${plan.digest}.tgz`;
      await this.deps.blobs.putImmutable(archiveKey, await packFiles(plan.files), "application/gzip");
      await this.repo.enqueueScan(plan.loc, plan.digest, archiveKey);
      // The item row must exist before its version (versions.item_id references items).
      await this.repo.upsertItem(item);
      const added = await this.repo.addVersion({
        itemId: plan.loc,
        digest: plan.digest,
        commit,
        installedDigest: plan.installedDigest,
        files: plan.files.length,
        indexedAt: at,
      });
      if (added) this.report.versionsAdded++;
    } else {
      await this.repo.upsertItem(item);
    }

    if (isNew) {
      await this.repo.appendEvent({ at, type: "new-item", itemId: plan.loc, digest: plan.digest });
      await writeState(this.repo, pendingKey, at, {});
    } else if (lastInstalled !== undefined && lastInstalled !== plan.installedDigest) {
      await this.repo.appendEvent({ at, type: "new-version", itemId: plan.loc, digest: plan.digest });
    }
    const indexKey = `digest:${plan.digest}`;
    if (!(await this.repo.getCrawlState(indexKey))) await writeState(this.repo, indexKey, at, { cursor: plan.loc });

    return { item: plan.loc, installed: plan.installedDigest };
  }
}

/**
 * One crawl run. Order: seeds, repos found in earlier runs (marketplace references
 * and code search), then new code-search candidates, then the MCP Registry, which
 * uses no GitHub budget and runs even after a rate-limit stop.
 */
export async function crawl(deps: CrawlDeps): Promise<CrawlReport> {
  const started = deps.now().getTime();
  const callsAtStart = deps.github.callsUsed();
  const report: CrawlReport = { reposChecked: 0, reposChanged: 0, versionsAdded: 0, skipped: {}, githubCalls: 0, durationMs: 0 };
  const finish = (stoppedEarly?: StopReason): CrawlReport => ({
    ...report,
    githubCalls: deps.github.callsUsed() - callsAtStart,
    ...(stoppedEarly ? { stoppedEarly } : {}),
    durationMs: deps.now().getTime() - started,
  });

  if ((await deps.repo.getFlags()).crawlPaused) return finish("paused");

  const crawler = new Crawler(deps, report, started);
  let stopped: StopReason | undefined;
  try {
    await crawler.walkRepos();
    await crawler.walkSearch();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    stopped = e.reason;
  }

  if (stopped !== "deadline") {
    const mcp = await crawlMcp({
      repo: deps.repo,
      fetch: deps.fetch,
      at: crawler.at(),
      signal: deps.signal,
      deadlineHit: () => crawler.deadlineHit(),
      count: (key, n) => crawler.count(key, n),
    });
    if (mcp.stoppedByDeadline) stopped = "deadline";
  }
  return finish(stopped);
}
