import { extractRepoArchive, DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, type Caps, type ExtractedFile, type RepoBounds } from "./archive.js";
import type { BlobStore } from "./blobs.js";
import { ArchiveTooLarge, RateLimited, type GitHubApi, type RepoMeta } from "./github.js";
import { licenseAllowsExcerpt } from "./licenses.js";
import type { IndexRepository } from "./repository.js";
import { REPO_RE } from "./sources/common.js";
import { cleanText } from "./text.js";
import { findItemsInRepo, loadSeeds } from "./sources/index.js";
import type { Item } from "./types.js";
import { itemId, planItem, type PlannedItem } from "./crawl/items.js";
import { pluginInstall } from "./install.js";
import { pickCover } from "./crawl/cover.js";
import { publishCover, sweepCovers, type ImageStore } from "./covers.js";
import { crawlMcp } from "./crawl/mcp.js";
import { addSource, clearEtag, delist, delistReplaced, markMissing, MAX_SOURCES, NOINDEX, releaseCopies, removeSource, revivedStatus } from "./crawl/ops.js";
import { packFiles } from "./crawl/pack.js";
import { noCoverKey, readJson, sameRepo, writeState, type Location, type RepoIdentity, type RepoState } from "./crawl/state.js";

export const SEARCH_QUERIES = [
  // Mods first: few enough to fit under the result limit, and nothing else finds them.
  '"modules" filename:hooks.json',
  "filename:marketplace.json path:.claude-plugin",
  "filename:plugin.json path:.claude-plugin",
  "filename:SKILL.md",
];
/** Bump when src/sources/ finds more in the same tree: repos read under older rules are read again. */
export const CRAWL_RULES = 2;
export const MAX_SEARCH_PAGES = 10;
/**
 * Time kept for code search at the end of a run. Re-checking known repos stops when only
 * this much is left, so a run that cannot re-check them all still searches.
 */
export const SEARCH_SHARE_MS = 15 * 60_000;
export const ITEM_TIMEOUT_MS = 120_000;
/** Most items taken from one repo, first by path; the rest are counted as `cap:repoItems`. */
export const MAX_REPO_ITEMS = 500;
/** Most repos kept in `repos:discovered`; past it new names are counted as `cap:discovered`. */
export const MAX_DISCOVERED = 10_000;
/**
 * Most repos of one GitHub account kept in `repos:discovered` (1% of MAX_DISCOVERED); past it
 * that account's new names are counted as `cap:discoveredOwner`. Without it one account with
 * thousands of repos, listed by its own marketplaces or found by code search, fills the list
 * and every later discovery is dropped. Keyed by the discovered repo's owner, not by who
 * referred it: code search has no referrer, and an aggregator marketplace may list hundreds
 * of accounts. Seeds are not in the list and have no quota.
 */
export const MAX_DISCOVERED_PER_OWNER = 100;
const NOINDEX_FILE = ".harness-noindex";

export interface CrawlDeps {
  repo: IndexRepository;
  github: GitHubApi;
  blobs: BlobStore;
  /** Where picture copies go. Without it no picture is copied. */
  images?: ImageStore;
  fetch: typeof fetch;
  now: () => Date;
  /** Run budget in milliseconds, measured with `now()` from the start of the run. */
  deadlineMs: number;
  /** Defaults to seeds.json. */
  seeds?: string[];
  /** Defaults to SEARCH_QUERIES. */
  searchQueries?: string[];
  /** Defaults to SEARCH_SHARE_MS, at most half the run. Unused with no search queries. */
  searchShareMs?: number;
  /** Per-item caps. Defaults to DEFAULT_CAPS. */
  caps?: Caps;
  /** Items taken from one repo. Defaults to MAX_REPO_ITEMS; tests lower it. */
  maxRepoItems?: number;
  /** Whole-repo extraction bounds. Defaults to DEFAULT_REPO_BOUNDS. */
  repoBounds?: RepoBounds;
  /** Per-repo wall-clock for fetch, extraction and item processing. Defaults to 120 s. */
  itemTimeoutMs?: number;
  /** Run-level abort; treated like the deadline. */
  signal?: AbortSignal;
  /** Defaults to MAX_DISCOVERED. */
  maxDiscovered?: number;
  /** Defaults to MAX_DISCOVERED_PER_OWNER. */
  maxDiscoveredPerOwner?: number;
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

/** The account part of `owner/name`. */
function ownerOf(repo: string): string {
  return repo.slice(0, repo.indexOf("/")).toLowerCase();
}

function reportKey(reason: string): string {
  if (reason.startsWith("cap:")) return reason;
  const i = reason.indexOf(":");
  return i < 0 ? reason : reason.slice(0, i);
}

type Fetched =
  | {
      ok: true;
      meta: RepoMeta;
      files: ExtractedFile[];
      plans: PlannedItem[];
      /** Ids of the items past MAX_REPO_ITEMS, not planned. */
      overflow: string[];
      referencedRepos: string[];
      noindex: boolean;
      errors: string[];
    }
  | { ok: false; reason: string; retry: boolean; noindex?: boolean };

class Crawler {
  readonly queue: string[] = [];
  readonly queued = new Set<string>();
  discovered: string[] = [];
  readonly discoveredKeys = new Set<string>();
  /** Discovered repos per owner (lowercased), for MAX_DISCOVERED_PER_OWNER. */
  readonly discoveredPerOwner = new Map<string, number>();
  discoveredDirty = false;
  /** Repos (lowercased) whose etags releaseCopies cleared while the current repo was processed. */
  released = new Set<string>();
  next = 0;
  /** End of the current phase, when it ends before the run does. */
  phaseEnd: number | undefined;
  /** Core requests were refused for the rest of the run: search finds repos without fetching them. */
  coreLimited = false;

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
    return this.runOver() || (this.phaseEnd !== undefined && this.deps.now().getTime() >= this.phaseEnd);
  }

  /**
   * Rate-limit waits end by the run's end, the current phase's end and `itemEnd`, so a wait
   * never eats the search share or outlives a repo's time limit (it stops the walk instead).
   */
  capWaits(itemEnd?: number): void {
    const ends = [this.started + this.deps.deadlineMs];
    if (this.phaseEnd !== undefined) ends.push(this.phaseEnd);
    if (itemEnd !== undefined) ends.push(itemEnd);
    this.deps.github.limitWaits?.(Math.min(...ends));
  }

  runOver(): boolean {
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

  /**
   * Remembers a repo found by reference or search, so later runs re-check it, and queues it.
   * The list is written by flushDiscovered. Past maxDiscovered, or past maxDiscoveredPerOwner
   * for the repo's account, a new name is neither kept nor queued.
   */
  discover(name: string): boolean {
    if (!REPO_RE.test(name) || this.queued.has(name.toLowerCase())) return false;
    const key = name.toLowerCase();
    if (!this.discoveredKeys.has(key)) {
      if (this.discovered.length >= (this.deps.maxDiscovered ?? MAX_DISCOVERED)) {
        this.count("cap:discovered");
        return false;
      }
      const owner = ownerOf(key);
      const held = this.discoveredPerOwner.get(owner) ?? 0;
      if (held >= (this.deps.maxDiscoveredPerOwner ?? MAX_DISCOVERED_PER_OWNER)) {
        this.count("cap:discoveredOwner");
        return false;
      }
      this.discoveredPerOwner.set(owner, held + 1);
      this.discoveredKeys.add(key);
      this.discovered.push(name);
      this.discoveredDirty = true;
    }
    return this.enqueue(name);
  }

  async flushDiscovered(): Promise<void> {
    if (!this.discoveredDirty) return;
    await writeState(this.repo, "repos:discovered", this.at(), { cursor: JSON.stringify(this.discovered) });
    this.discoveredDirty = false;
  }

  /** Drops a repo from the discovered list. Seeds are never in it. */
  async forget(name: string): Promise<void> {
    const key = name.toLowerCase();
    if (!this.discoveredKeys.delete(key)) return;
    const owner = ownerOf(key);
    this.discoveredPerOwner.set(owner, (this.discoveredPerOwner.get(owner) ?? 1) - 1);
    this.discovered = this.discovered.filter((d) => d.toLowerCase() !== key);
    this.discoveredDirty = true;
    await this.flushDiscovered();
  }

  async savePosition(name: string | undefined): Promise<void> {
    await writeState(this.repo, "crawl:position", this.at(), name ? { cursor: name.toLowerCase() } : {});
  }

  /**
   * Processes the queue to its end. On a stop, records where to resume the repo walk unless
   * `walking` is false: repos found by search are in the discovered list and walked later.
   */
  async drain(walking = true): Promise<void> {
    while (this.next < this.queue.length) {
      const name = this.queue[this.next];
      try {
        if (this.deadlineHit()) throw new Stop("deadline");
        await this.processRepo(name);
      } catch (e) {
        if (e instanceof Stop) {
          if (walking) await this.savePosition(name);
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
    // A list saved before the per-owner quota may hold more than it allows: those entries
    // stay (they leave as repos go), and the account gets no new ones until it is under.
    for (const d of this.discovered) {
      const key = d.toLowerCase();
      if (this.discoveredKeys.has(key)) continue;
      this.discoveredKeys.add(key);
      this.discoveredPerOwner.set(ownerOf(key), (this.discoveredPerOwner.get(ownerOf(key)) ?? 0) + 1);
    }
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
          for (const r of repos) this.discover(r);
          await this.flushDiscovered();
          if (!this.coreLimited) {
            try {
              await this.drain(false);
            } catch (e) {
              // Core refused: keep searching; what is found is saved and fetched by a later run.
              if (!(e instanceof Stop) || e.reason !== "rate-limit") throw e;
              this.coreLimited = true;
            }
          }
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

  /** Whether the repo holds the opt-out marker at `commit`, asked without its archive. Unknown counts as no. */
  async noindexAt(name: string, commit: string): Promise<boolean> {
    try {
      return await this.deps.github.hasFile(name, commit, NOINDEX_FILE);
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      return false;
    }
  }

  async fetchRepo(name: string, commit: string, signal: AbortSignal): Promise<Fetched> {
    const meta = await this.deps.github.repoMeta(name);
    let tgz: Uint8Array;
    try {
      tgz = await this.deps.github.archive(name, commit, signal);
    } catch (e) {
      if (e instanceof ArchiveTooLarge) return { ok: false, reason: "cap:archive", retry: false, noindex: await this.noindexAt(name, commit) };
      throw e;
    }
    const extracted = await extractRepoArchive(tgz, this.deps.repoBounds ?? DEFAULT_REPO_BOUNDS);
    // A repo over a bound can still opt out: the marker is looked up on its own.
    if (!extracted.ok) return { ok: false, reason: extracted.reason, retry: false, noindex: await this.noindexAt(name, commit) };
    const found = findItemsInRepo(name, extracted.files);
    // The opt-out counts even when the marker is a link or too large to keep.
    const noindex =
      found.noindex || extracted.large.some((f) => f.path === NOINDEX_FILE) || extracted.links.some((l) => l.path === NOINDEX_FILE);
    const licensed = licenseAllowsExcerpt(meta.license);
    const plans: PlannedItem[] = [];
    const overflow: string[] = [];
    if (!noindex) {
      // Path order (stable, so the first adapter to find a path still wins it) makes the same
      // items fit under MAX_REPO_ITEMS every run. An item's id is fixed by its path.
      const items = [...found.items].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const paths = new Set<string>();
      for (const d of items) {
        if (paths.has(d.path)) continue;
        paths.add(d.path);
        if (plans.length >= (this.deps.maxRepoItems ?? MAX_REPO_ITEMS)) overflow.push(itemId(name, d.path));
        else {
          const plan = planItem(name, d, licensed, extracted, this.deps.caps ?? DEFAULT_CAPS);
          const cover = licensed && this.deps.images ? pickCover(extracted, name, plan.path) : undefined;
          plans.push(cover ? { ...plan, cover } : plan);
        }
      }
    }
    return { ok: true, meta, files: extracted.files, plans, overflow, referencedRepos: found.referencedRepos, noindex, errors: found.errors };
  }

  async processRepo(requested: string): Promise<void> {
    const key = `repo:${requested.toLowerCase()}`;
    const prev = await this.repo.getCrawlState(key);
    const { value } = await readJson<RepoState>(this.repo, key);
    const state: RepoState = value && typeof value.name === "string" && value.locations ? value : { name: requested, locations: {} };
    const name = state.name;
    let identity = state.identity;
    // Repos read under older rules are fetched even when their head has not moved.
    const etag = state.rules === CRAWL_RULES ? prev?.etag : undefined;
    const save = (etag: string | undefined, locations: Record<string, Location>, goneSince?: string, rules: number | undefined = CRAWL_RULES) =>
      writeState(this.repo, key, this.at(), {
        cursor: JSON.stringify({
          name,
          locations,
          ...(identity ? { identity } : {}),
          ...(goneSince !== undefined ? { goneSince } : {}),
          ...(rules !== undefined ? { rules } : {}),
        } satisfies RepoState),
        ...(etag ? { etag } : {}),
      });
    this.released = new Set();

    let fetched: Fetched;
    let head;
    try {
      try {
        head = await this.deps.github.headCommit(name, etag);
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
        // A repo found by reference or search that was already gone last run stops being checked.
        if (state.goneSince !== undefined) await this.forget(name);
        // Keep the locations so a repo that comes back revives its items (when it is the same GitHub repo);
        // drop the etag so it is re-checked in full.
        await save(undefined, state.locations, state.goneSince ?? this.at());
        return;
      }
      this.report.reposChanged++;
      const commit = head.commit;
      try {
        const itemMs = this.deps.itemTimeoutMs ?? ITEM_TIMEOUT_MS;
        // A wait must end well inside the item limit, or the timeout would orphan the sleeping request.
        this.capWaits(this.deps.now().getTime() + itemMs / 2);
        try {
          fetched = await withDeadline(itemMs, this.deps.signal, (signal) => this.fetchRepo(name, commit, signal));
        } finally {
          this.capWaits();
        }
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
    // A deadline can still stop between items; the repo is then left unsaved and redone next run.
    const at = this.at();
    if (!fetched.ok) {
      this.count(reportKey(fetched.reason));
      if (fetched.retry) {
        // Transient (timeout, GitHub error): nothing durable; the old etag makes the next run retry this commit.
        await save(prev?.etag, state.locations, undefined, state.rules);
        return;
      }
      if (fetched.noindex) {
        await save(head.etag, await this.applyNoindex(state.locations, at));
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
    if (fetched.overflow.length > 0) this.count("cap:repoItems", fetched.overflow.length);
    for (const r of fetched.referencedRepos) await this.addReferrer(r, name);
    await this.flushDiscovered();

    // The same name on a different GitHub repo (deleted or renamed, then re-registered) is a new
    // repo. The old repo's items are delisted (REPO_REPLACED), never revived under their ids with
    // the new owner's content: an item at the same path stays delisted until an admin relists it.
    const current: RepoIdentity = { createdAt: fetched.meta.createdAt, ...(fetched.meta.id !== undefined ? { id: fetched.meta.id } : {}) };
    const fresh = identity !== undefined && !sameRepo(identity, current);
    identity = current;
    if (fresh) {
      for (const [loc, l] of Object.entries(state.locations)) {
        if (l.item !== loc) await removeSource(this.repo, l.item, loc);
        else if (await delistReplaced(this.repo, loc, at)) await this.releaseCopies(loc);
      }
    }

    if (fetched.noindex) {
      await save(head.etag, await this.applyNoindex(state.locations, at));
      return;
    }

    const listedBy = ((await readJson<string[]>(this.repo, `referrers:${name.toLowerCase()}`)).value ?? []).map((m) => `listed-by:gh:${m}`);
    const locations: Record<string, Location> = {};
    for (const [i, plan] of fetched.plans.entries()) {
      // Stop between items: this repo's state is not saved, so the next run redoes it (events are at-least-once).
      if (i > 0 && this.deadlineHit()) throw new Stop("deadline");
      const prevLoc = fresh ? undefined : state.locations[plan.loc];
      locations[plan.loc] = await this.recordItem(plan, prevLoc, fetched.meta, name, head.commit, at, listedBy, fresh);
    }
    // An item still in the repo but past MAX_REPO_ITEMS this commit keeps its location as it
    // was: it is not missing, and it must not flap as lower-sorting paths come and go.
    if (!fresh) {
      for (const loc of fetched.overflow) {
        const l = state.locations[loc];
        if (l && !locations[loc]) locations[loc] = l;
      }
    }
    for (const [loc, l] of Object.entries(state.locations)) {
      if (locations[loc]) continue;
      if (l.item === loc) await this.primaryMissing(loc, at);
      else await removeSource(this.repo, l.item, loc);
    }
    // A location of this repo was released while the repo was processed: leave the etag so the next run re-judges it.
    await save(this.released.has(name.toLowerCase()) ? undefined : head.etag, locations);
  }

  /** The `.harness-noindex` opt-out: delists this repo's items, drops its copies. Returns the locations to keep. */
  async applyNoindex(previous: Record<string, Location>, at: string): Promise<Record<string, Location>> {
    const kept: Record<string, Location> = {};
    for (const [loc, l] of Object.entries(previous)) {
      if (l.item === loc) {
        if (await delist(this.repo, loc, NOINDEX, at)) await this.releaseCopies(loc);
        kept[loc] = l;
      } else {
        await removeSource(this.repo, l.item, loc);
      }
    }
    return kept;
  }

  async primaryMissing(id: string, at: string): Promise<void> {
    if (await markMissing(this.repo, id, at)) await this.releaseCopies(id);
  }

  async releaseCopies(id: string): Promise<void> {
    for (const r of await releaseCopies(this.repo, id, this.at())) this.released.add(r);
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
    this.discover(target);
  }

  /** Whether item `id` is active and its current version is the tree `digest`. */
  async holds(id: string, digest: string): Promise<boolean> {
    if ((await this.repo.getItem(id))?.status !== "active") return false;
    // Both reads: latestVersion is stale after a revert, currentDigest after a README-only change.
    return (await this.repo.latestVersion(id))?.digest === digest && (await this.repo.currentDigest(id)) === digest;
  }

  /** The copy an item should show after this crawl, stored if it is new. */
  async coverFor(plan: PlannedItem, item: Item, license: string | undefined, current: Item["cover"]): Promise<Item["cover"]> {
    if (item.status !== "active" || license === undefined || !licenseAllowsExcerpt(license)) return undefined;
    // An item over a cap records nothing new, and keeps the copy it has.
    if (!this.deps.images || plan.skip !== undefined) return current;
    if (!plan.cover) return undefined;
    // Asked only of items with a picture: a query for every item slows a large repo's crawl.
    if ((await this.repo.getCrawlState(noCoverKey(item.id)))?.cursor === "1") return undefined;
    try {
      return await publishCover(this.repo, this.deps.images, { id: item.id, repo: item.repo!, license, source: plan.cover }, current, this.deps.now());
    } catch {
      // A picture is never a reason to lose the item: keep what it had and try again next change.
      this.count("error:cover");
      return current;
    }
  }

  async recordItem(
    plan: PlannedItem,
    prevLoc: Location | undefined,
    meta: RepoMeta,
    repoName: string,
    commit: string,
    at: string,
    listedBy: string[],
    /** The repo is a new one under a known name: an existing row for this id belongs to the old one. */
    fresh = false,
  ): Promise<Location> {
    if (plan.skip === "unsupported-path") {
      // No row for an id the API and admin CLI cannot address: it could never be listed or delisted.
      this.count(reportKey(plan.skip));
      return prevLoc ?? { item: plan.loc };
    }
    const existing = await this.repo.getItem(plan.loc);
    const own = fresh ? null : existing;
    let canonical = plan.loc;
    if (!existing && plan.skip === undefined) {
      const target = (await this.repo.getCrawlState(`digest:${plan.digest}`))?.cursor;
      if (target && target !== plan.loc && (await this.holds(target, plan.digest))) canonical = target;
    }
    if (prevLoc && prevLoc.item !== plan.loc && prevLoc.item !== canonical) await removeSource(this.repo, prevLoc.item, plan.loc);
    if (canonical !== plan.loc) {
      if (await addSource(this.repo, canonical, plan.loc)) return { item: canonical };
      // No room on the item: a copy not in its sources would never be released, so it stands alone.
      this.count("cap:sources");
    }
    // The old repo's copies were judged against its tree, not this one.
    if (fresh && existing) await this.releaseCopies(plan.loc);

    // Events are decided from repo state, which is saved only after every write for the repo,
    // so a crash anywhere in between re-emits on the next run (at-least-once, never lost).
    const pendingKey = `pending-new:${plan.loc}`;
    const isNew = !own || (await this.repo.getCrawlState(pendingKey))?.cursor === "1";
    if (!own) await writeState(this.repo, pendingKey, at, { cursor: "1" });
    const latest = await this.repo.latestVersion(plan.loc);
    const ownPrev = prevLoc?.item === plan.loc ? prevLoc : undefined;
    const lastInstalled = ownPrev?.installed !== undefined ? ownPrev.installed : latest?.installedDigest;
    const lastDigest = ownPrev?.digest ?? latest?.digest;

    const sources = own ? [...own.sources] : [];
    if (!sources.includes(plan.loc)) sources.unshift(plan.loc);
    for (const s of listedBy) if (sources.length < MAX_SOURCES && !sources.includes(s)) sources.push(s);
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
      ...revivedStatus(existing),
      ...(plan.excerpt !== undefined ? { excerpt: plan.excerpt } : {}),
      ...installFor(plan, repoName),
    };
    const cover = await this.coverFor(plan, item, meta.license, own?.cover);
    if (cover) item.cover = cover;

    if (plan.skip !== undefined) {
      // Over a per-item cap or holding a link: keep the item and say why, but record no version,
      // archive or scan. A new item keeps its pending-new marker, so its first good version
      // raises new-item.
      this.count(reportKey(plan.skip));
      await this.repo.upsertItem({ ...item, lastSkip: { reason: plan.skip, commit, at } });
      return {
        item: plan.loc,
        ...(ownPrev?.installed !== undefined ? { installed: ownPrev.installed } : {}),
        ...(ownPrev?.digest !== undefined ? { digest: ownPrev.digest } : {}),
      };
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

    // This item no longer holds its old tree: copies of that tree must stop pointing here.
    if (lastDigest !== undefined && lastDigest !== plan.digest) {
      const oldKey = `digest:${lastDigest}`;
      if ((await this.repo.getCrawlState(oldKey))?.cursor === plan.loc) await writeState(this.repo, oldKey, at, {});
      await this.releaseCopies(plan.loc);
    }
    const indexKey = `digest:${plan.digest}`;
    const indexed = (await this.repo.getCrawlState(indexKey))?.cursor;
    if (indexed !== plan.loc && (!indexed || !(await this.holds(indexed, plan.digest)))) {
      await writeState(this.repo, indexKey, at, { cursor: plan.loc });
    }

    return { item: plan.loc, installed: plan.installedDigest, digest: plan.digest };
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

  // Removals run even while crawling is paused, and again at the end for this run's changes.
  const sweep = async () => {
    if (!deps.images) return;
    const { failed } = await sweepCovers(deps.repo, deps.images, deps.now());
    if (failed > 0) report.skipped["error:coverRemoval"] = (report.skipped["error:coverRemoval"] ?? 0) + failed;
  };
  await sweep();
  if ((await deps.repo.getFlags()).crawlPaused) return finish("paused");

  const crawler = new Crawler(deps, report, started);
  let stopped: StopReason | undefined;
  const queries = deps.searchQueries ?? SEARCH_QUERIES;
  if (queries.length > 0) {
    const share = Math.min(deps.searchShareMs ?? SEARCH_SHARE_MS, deps.deadlineMs / 2);
    crawler.phaseEnd = started + deps.deadlineMs - share;
  }
  crawler.capWaits();
  try {
    await crawler.walkRepos();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    if (e.reason === "rate-limit") crawler.coreLimited = true;
    else if (crawler.runOver()) stopped = "deadline";
    // Otherwise the walk used its share; the rest of the queue waits for the next run.
  }
  crawler.phaseEnd = undefined;
  crawler.capWaits();
  crawler.queue.length = crawler.next;
  if (!stopped) {
    try {
      await crawler.walkSearch();
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      stopped = e.reason;
    }
  }
  if (!stopped && crawler.coreLimited) stopped = "rate-limit";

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
  await deps.repo.markCopies();
  await sweep();
  return finish(stopped);
}

/** A plugin listed by its own repo's marketplace.json installs as <name>@<marketplace> after adding that repo. */
function installFor(plan: PlannedItem, repo: string): Pick<Item, "install"> {
  if (plan.kind !== "plugin" || plan.marketplace === undefined) return {};
  const install = pluginInstall(repo, plan.marketplace, plan.name);
  return install ? { install } : {};
}
