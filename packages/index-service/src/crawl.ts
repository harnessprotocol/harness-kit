import { extractRepoArchive, INDEX_CAPS, INDEX_REPO_BOUNDS, type Caps, type ExtractedFile, type RepoBounds } from "./archive.js";
import type { BlobStore } from "./blobs.js";
import { ArchiveTooLarge, MAX_SEARCH_PAGES, RateLimited, REFRESH_BATCH, SEARCH_PAGE_SIZE, type GitHubApi, type RepoMeta, type SearchPage } from "./github.js";
import { licenseAllowsExcerpt } from "./licenses.js";
import type { IndexRepository, ListedFreshness, RefreshLane } from "./repository.js";
import { REPO_RE } from "./sources/common.js";
import { cleanText } from "./text.js";
import { findItemsInRepo, loadSeeds } from "./sources/index.js";
import type { Item, RepoHead } from "./types.js";
import { itemId, planItem, type PlannedItem } from "./crawl/items.js";
import { pluginInstall } from "./install.js";
import { pickCover } from "./crawl/cover.js";
import { publishCover, sweepCovers, type ImageStore } from "./covers.js";
import { crawlMcp, type McpReport } from "./crawl/mcp.js";
import { readMcpPackages } from "./crawl/mcp-packages.js";
import { addSource, clearEtag, delist, delistReplaced, markMissing, MAX_SOURCES, NOINDEX, releaseCopies, removeSource, revivedStatus, unlistRepo } from "./crawl/ops.js";
import { JUDGED_KEY, verdict, type BarReason } from "./crawl/bar.js";
import { curatedRepo } from "./crawl/curation.js";
import { packFiles } from "./crawl/pack.js";
import { overCap, rootRange, sliceQuery, splitSlice, SWEEP_CYCLE_MS, SWEEP_QUERIES, SWEEP_TOPICS, sweepKey, type SweepQuery } from "./crawl/sweep.js";
import { extractItemFiles, withUnread } from "./crawl/large.js";
import { CAPS_KEY, MARK_COPIES_KEY, WIDE_GATE_ITEMS, WIDE_GATE_KEY, noCoverKey, readJson, sameRepo, writeState, type Location, type RepoIdentity, type RepoState } from "./crawl/state.js";

/** Bump when src/sources/ finds more in the same tree: repos read under older rules are read again. */
export const CRAWL_RULES = 2;
/**
 * Time the sweep gets at the start of a run, at most half the run. With the shares below it leaves the
 * walk at least 9 of the default 40 minutes; at 15 minutes it left 2, or about 23 repos a run.
 */
export const SEARCH_SHARE_MS = 8 * 60_000;
export const ITEM_TIMEOUT_MS = 120_000;
/** Most items taken from one repo, first by path; the rest are counted as `cap:repoItems`. */
export const MAX_REPO_ITEMS = 500;
/**
 * Most repos of one GitHub account walked in one run; the rest wait for later runs
 * (`cap:ownerRun`). Keeps one account with thousands of repos from filling a run.
 */
export const MAX_PER_OWNER_RUN = 20;
/** Most pending repos read for one run's walk, most stars first. */
export const PENDING_LIMIT = 5000;
/** How much longer a repo waits after each walk in a row that settled nothing. */
export const FAIL_BACKOFF_MS = 6 * 3600_000;
/** Most of a run spent on the batched repo check before walking. */
export const REFRESH_SHARE_MS = 10 * 60_000;
/** Turns of the batched check: half go to listed repos; a lane with nothing left gives up its turns. */
export const REFRESH_ORDER: readonly RefreshLane[] = ["listed", "new", "listed", "rest"];
/** A listed repo not checked for this long is overdue: the run logs a warning. Eight runs at the 6-hour schedule. */
export const LISTED_OVERDUE_MS = 48 * 3600_000;
/**
 * The end of a run kept for the MCP Registry. The repo walk always has more to do, so without
 * this it used the whole run and the registry step never started. At most a quarter of the run.
 */
export const MCP_SHARE_MS = 10 * 60_000;
/**
 * The end of a run kept for the npm packages of MCP servers, after the registry step. A full walk of
 * the registry takes several runs and uses all the time it gets. At most a tenth of the run.
 */
export const MCP_PACKAGES_SHARE_MS = 3 * 60_000;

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
  /** Defaults to SWEEP_QUERIES. */
  sweepQueries?: readonly SweepQuery[];
  /** Defaults to SEARCH_SHARE_MS, at most half the run. Unused with no sweep queries. */
  searchShareMs?: number;
  /** Defaults to WIDE_GATE_ITEMS. */
  wideGateItems?: number;
  /** Defaults to PENDING_LIMIT; tests lower it. */
  pendingLimit?: number;
  /** Per-item caps. Defaults to INDEX_CAPS. */
  caps?: Caps;
  /** Items taken from one repo. Defaults to MAX_REPO_ITEMS; tests lower it. */
  maxRepoItems?: number;
  /** Whole-repo extraction bounds. Defaults to INDEX_REPO_BOUNDS. */
  repoBounds?: RepoBounds;
  /** Per-repo wall-clock for fetch, extraction and item processing. Defaults to 120 s. */
  itemTimeoutMs?: number;
  /** Run-level abort; treated like the deadline. */
  signal?: AbortSignal;
  /** Defaults to REFRESH_SHARE_MS. */
  refreshShareMs?: number;
  /** Defaults to MAX_PER_OWNER_RUN. */
  maxPerOwnerRun?: number;
}

export type StopReason = "rate-limit" | "deadline" | "paused";

/** What the listing bar did in one run (IQ-13). */
export interface QualityReport {
  /** Repos walked this run whose items are listed. */
  reposListed: number;
  /** Repos watched and not walked, after this run. */
  reposWatched: number;
  /** Watched repos that met the bar this run, queued for a walk in the same run. */
  reposPromoted: number;
  /** Items unlisted this run, by reason. */
  unlisted: Record<string, number>;
}

/** Whether `topics` holds one the sweep searches. */
export function isTopical(topics: readonly string[]): boolean {
  return topics.some((t) => SWEEP_TOPICS.includes(t.toLowerCase()));
}

export interface CrawlReport {
  reposChecked: number;
  reposChanged: number;
  versionsAdded: number;
  /** Items first indexed in the run. */
  itemsAdded?: number;
  /** Time markCopies took at the end of the run. */
  markCopiesMs?: number;
  skipped: Record<string, number>;
  quality?: QualityReport;
  /** The MCP Registry step, when it ran. */
  mcp?: McpReport;
  /** MCP servers' npm packages stored for scanning. */
  mcpPackages?: number;
  /** Listed repos (walked, not watched) after this run, and how many were not checked for LISTED_OVERDUE_MS. */
  listed?: ListedFreshness;
  /** The wide-crawl gate is closed: repos found by search wait for `admin resume-wide`. */
  wideGateClosed?: true;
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

/** Takes one of each list in turn, `a` first, then what is left of the longer one. */
function inTurn<T>(a: readonly T[], b: readonly T[]): T[] {
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [...a.slice(i, i + 1), ...b.slice(i, i + 1)]).flat();
}

function reportKey(reason: string): string {
  if (reason.startsWith("cap:")) return reason;
  const i = reason.indexOf(":");
  return i < 0 ? reason : reason.slice(0, i);
}

type Fetched =
  /** Below the listing bar: no archive was fetched. */
  | { ok: "watch"; reason: BarReason; meta: RepoMeta; topical: boolean }
  | {
      ok: true;
      meta: RepoMeta;
      files: ExtractedFile[];
      plans: PlannedItem[];
      /** Ids of the items past MAX_REPO_ITEMS, not planned. */
      overflow: string[];
      referencedRepos: string[];
      /** Ids of the items found and not listed, with why (app-skill, test-folder). */
      excluded: Array<{ loc: string; reason: string }>;
      noindex: boolean;
      errors: string[];
    }
  | { ok: false; reason: string; retry: boolean; noindex?: boolean };

class Crawler {
  readonly queue: string[] = [];
  readonly queued = new Set<string>();
  /** Repos marketplaces referenced this run, not yet stored as candidates. */
  readonly found: string[] = [];
  /** Repos queued this run that were found by search and never walked, by lowercased name. */
  readonly newFinds = new Set<string>();
  /** Items first indexed this run. */
  itemsAdded = 0;
  /** Items counted toward the wide-crawl gate, or "open" once an operator lifted it. */
  gate: number | "open" = 0;
  /** Repos queued this run per owner (lowercased), for MAX_PER_OWNER_RUN. */
  readonly perOwner = new Map<string, number>();
  /** Head commit each pending repo had at the last check, by lowercased name. */
  readonly heads = new Map<string, string>();
  /** Repos (lowercased) whose etags releaseCopies cleared while the current repo was processed. */
  released = new Set<string>();
  next = 0;
  /** End of the current phase, when it ends before the run does. */
  phaseEnd: number | undefined;
  /** The one-time judgement has run: listed repos and items may now be unlisted. */
  judged = false;
  readonly quality: QualityReport = { reposListed: 0, reposWatched: 0, reposPromoted: 0, unlisted: {} };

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

  unlisted(reason: string, n = 1): void {
    if (n > 0) this.quality.unlisted[reason] = (this.quality.unlisted[reason] ?? 0) + n;
  }

  async loadJudged(): Promise<void> {
    this.judged = (await this.repo.getCrawlState(JUDGED_KEY))?.cursor !== undefined;
  }

  /**
   * When the per-item caps are not those of the last run, clears the etags of repos holding a plugin
   * skipped for its size, so this run and the next ones read them again, in turn with the other repos.
   */
  async rereadOnNewCaps(): Promise<void> {
    const caps = JSON.stringify(this.deps.caps ?? INDEX_CAPS);
    if ((await this.repo.getCrawlState(CAPS_KEY))?.cursor === caps) return;
    await this.repo.clearSizeSkippedEtags();
    // Last, so a crash in between only clears them twice.
    await writeState(this.repo, CAPS_KEY, this.at(), { cursor: caps });
  }

  /**
   * Re-judges every checked repo by the listing bar. A watched repo that meets it again is walked
   * in this run (IQ-4); a listed repo gone quiet or archived has its items unlisted (IQ-8, IQ-10).
   */
  async judge(): Promise<void> {
    const { changes, watched } = await this.repo.judgeCandidates(this.at(), this.judged);
    this.quality.reposWatched += watched;
    for (const c of changes) {
      if (c.to === null) {
        if (c.from !== null) this.quality.reposPromoted++;
      } else if (c.wasListed) {
        this.unlisted(c.to, await unlistRepo(this.repo, c.name, c.to, this.at()));
      }
    }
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

  /**
   * Queues a repo once per run (case-insensitive). Past MAX_PER_OWNER_RUN for its account it
   * waits for a later run. Returns true when newly queued.
   */
  enqueue(name: string): boolean {
    if (!REPO_RE.test(name)) return false;
    const key = name.toLowerCase();
    if (this.queued.has(key)) return false;
    const owner = ownerOf(key);
    const held = this.perOwner.get(owner) ?? 0;
    if (held >= (this.deps.maxPerOwnerRun ?? MAX_PER_OWNER_RUN)) {
      this.count("cap:ownerRun");
      return false;
    }
    this.perOwner.set(owner, held + 1);
    this.queued.add(key);
    this.queue.push(name);
    return true;
  }

  /** Remembers a repo a marketplace references, so later runs re-check it, and queues it. Stored by flushDiscovered. */
  discover(name: string): boolean {
    if (!REPO_RE.test(name)) return false;
    this.found.push(name);
    return this.enqueue(name);
  }

  async flushDiscovered(): Promise<void> {
    if (this.found.length > 0) await this.repo.addCandidates(this.found, "reference", this.at());
    this.found.length = 0;
  }

  gateClosed(): boolean {
    return this.gate !== "open" && this.gate >= (this.deps.wideGateItems ?? WIDE_GATE_ITEMS);
  }

  async loadGate(): Promise<void> {
    const cursor = (await this.repo.getCrawlState(WIDE_GATE_KEY))?.cursor;
    const n = Number(cursor);
    this.gate = cursor === "open" ? "open" : Number.isSafeInteger(n) && n >= 0 ? n : 0;
  }

  /**
   * Counts items a search find added toward the gate after each such repo. Adds to the stored
   * count, so an operator's resume-wide during the run is kept.
   */
  async countTowardGate(added: number): Promise<void> {
    if (added <= 0) return;
    await this.loadGate();
    if (this.gate === "open") return;
    this.gate += added;
    await writeState(this.repo, WIDE_GATE_KEY, this.at(), { cursor: String(this.gate) });
  }

  /** Forgets a repo found by reference or search. Seeds stay. */
  async forget(name: string): Promise<void> {
    await this.repo.removeCandidate(name);
  }

  /**
   * Checks known repos in batches of REFRESH_BATCH until `end`, taking a batch from each lane of
   * REFRESH_ORDER in turn. One queue with never-checked repos first left listed repos unchecked
   * from 2026-12-19 to 2026-12-28, while the sweep found more new repos than a run could check.
   */
  async refresh(end: number): Promise<void> {
    const ask = this.deps.github.refreshRepos?.bind(this.deps.github);
    if (!ask) return;
    const before = new Date(this.started).toISOString();
    const empty = new Set<RefreshLane>();
    for (let turn = 0; this.deps.now().getTime() < end && !this.deadlineHit(); turn++) {
      const lane = REFRESH_ORDER[turn % REFRESH_ORDER.length]!;
      if (empty.has(lane)) {
        if (REFRESH_ORDER.every((l) => empty.has(l))) return;
        continue;
      }
      const names = await this.repo.candidatesToRefresh(lane, before, REFRESH_BATCH);
      if (names.length === 0) {
        empty.add(lane);
        continue;
      }
      let results: Map<string, RepoHead | null>;
      try {
        results = await this.checkBatch(ask, names);
      } catch (e) {
        // The check only saves requests: when it fails, the walk falls back to asking per repo.
        this.count(e instanceof RateLimited ? "rate-limit:graphql" : "error:graphql");
        if (!(e instanceof RateLimited)) console.warn(`batched repo check failed: ${String((e as Error).message ?? e).slice(0, 200)}`);
        return;
      }
      // A name the answer left out is noted as checked with nothing known, so it is walked.
      for (const n of names) if (!results.has(n)) results.set(n, null);
      for (const r of results.values()) if (r?.topics) r.topical = isTopical(r.topics);
      await this.repo.recordRefresh(results, this.at());
    }
  }

  /**
   * Asks for a batch; a failure other than a rate limit is tried once more as two halves, since
   * a large batch can time out where smaller ones answer. Throws when a half fails too.
   */
  async checkBatch(ask: (names: string[]) => Promise<Map<string, RepoHead | null>>, names: string[]): Promise<Map<string, RepoHead | null>> {
    try {
      return await ask(names);
    } catch (e) {
      if (e instanceof RateLimited || names.length < 2) throw e;
      this.count("retry:graphql");
      const mid = Math.ceil(names.length / 2);
      return new Map([...(await ask(names.slice(0, mid))), ...(await ask(names.slice(mid)))]);
    }
  }

  /** Processes the queue to its end. A repo stopped partway stays pending for the next run. */
  async drain(): Promise<void> {
    while (this.next < this.queue.length) {
      const name = this.queue[this.next];
      const key = name.toLowerCase();
      try {
        if (this.deadlineHit()) throw new Stop("deadline");
        if (this.newFinds.has(key) && this.gateClosed()) {
          // Waits, unwalked, until an operator has seen the cost and lifted the gate.
          this.count("cap:wideGate");
          this.next++;
          continue;
        }
        const before = this.itemsAdded;
        try {
          const result = await this.processRepo(name);
          if (result === "watched") await this.repo.markWalked(name, undefined, CRAWL_RULES, this.at());
          else {
            const done = result === "unchanged" ? this.heads.get(key) : result;
            await this.repo.markWalked(name, done, CRAWL_RULES, this.at(), result === undefined);
          }
        } finally {
          // Also when a stop or a failed write ends the repo partway: its items so far are indexed.
          if (this.newFinds.has(key)) await this.countTowardGate(this.itemsAdded - before);
        }
      } catch (e) {
        if (e instanceof Stop) throw e;
        // One repo's failure (a rejected write, a bug on hostile input) must not stall the crawl:
        // its etag was not advanced, so the next run retries it. Only a Stop ends the run.
        this.count("error:db");
      }
      this.next++;
    }
  }

  /** Checks known repos cheaply, then walks those that changed: `unread` ones and the rest in turn. */
  async walkRepos(refreshEnd: number): Promise<void> {
    await this.repo.addCandidates(this.deps.seeds ?? loadSeeds(), "seed", this.at());
    await this.refresh(refreshEnd);
    await this.judge();
    // Held back in the query, so finds waiting on the gate cannot crowd indexed repos out of the limit.
    const pending = await this.repo.pendingCandidates(CRAWL_RULES, this.deps.pendingLimit ?? PENDING_LIMIT, this.at(), FAIL_BACKOFF_MS, this.gateClosed());
    for (const c of inTurn(pending.filter((c) => c.unread), pending.filter((c) => !c.unread))) {
      if (c.head !== undefined) this.heads.set(c.name.toLowerCase(), c.head);
      if (this.enqueue(c.name) && c.newFind) this.newFinds.add(c.name.toLowerCase());
    }
    await this.drain();
  }

  /**
   * Advances each query's sweep in order until the phase ends: reads the lowest pending range a
   * page at a time, splits a range holding more than a search returns, and starts a query again
   * a week after its last range was read. Found repos are stored, not walked: the walk takes
   * them most stars first. A search refusal ends the sweep for this run.
   */
  async sweep(): Promise<void> {
    for (const q of this.deps.sweepQueries ?? SWEEP_QUERIES) {
      const key = sweepKey(q);
      for (;;) {
        if (this.deadlineHit()) return;
        const slice = await this.repo.nextSweepSlice(key);
        if (slice === null) {
          const finished = await this.repo.sweepFinishedAt(key);
          if (finished !== null && this.deps.now().getTime() - Date.parse(finished) < SWEEP_CYCLE_MS) break;
          const [lo, hi] = rootRange(q, this.deps.now());
          await this.repo.startSweep(key, lo, hi, this.at());
          continue;
        }
        let page: SearchPage;
        try {
          page = await this.deps.github.search(q.kind, sliceQuery(q, slice), slice.page);
        } catch (e) {
          if (e instanceof RateLimited) {
            this.count("rate-limit:search");
            return;
          }
          // Left pending: a later run tries the same page again.
          this.count("error:search");
          break;
        }
        const repos = page.repos.filter((r) => REPO_RE.test(r));
        if (repos.length > 0) await this.repo.addCandidates(repos, "search", this.at());
        if (slice.page === 1 && overCap(page.total) && slice.hi > slice.lo) {
          await this.repo.putSweepSlices(splitSlice(slice, page.total, this.at()));
          continue;
        }
        const last = page.repos.length === 0 || slice.page * SEARCH_PAGE_SIZE >= page.total || slice.page >= MAX_SEARCH_PAGES;
        // One file size or one day with more results than a search returns: read what it gives.
        if (last && overCap(page.total)) this.count("cap:searchSlice");
        await this.repo.putSweepSlices([
          {
            ...slice,
            total: page.total,
            page: last ? slice.page : slice.page + 1,
            state: last ? (overCap(page.total) ? "truncated" : "done") : "pending",
            updatedAt: this.at(),
          },
        ]);
      }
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

  async fetchRepo(name: string, commit: string, signal: AbortSignal, listed: boolean, firstSeen: string): Promise<Fetched> {
    const meta = await this.deps.github.repoMeta(name);
    const topical = isTopical(meta.topics ?? []);
    // The bar is judged on the repo's own stars, a fork's included (IQ-5), before any content is fetched (IQ-3).
    const curated = curatedRepo(name);
    const watch = verdict({ stars: meta.stars, pushedAt: meta.pushedAt, archived: meta.archived === true, firstSeen, ...(curated ? { curated } : {}) }, listed, this.judged, this.deps.now());
    if (watch !== null) return { ok: "watch", reason: watch, meta, topical };
    let tgz: Uint8Array;
    try {
      tgz = await this.deps.github.archive(name, commit, signal);
    } catch (e) {
      if (e instanceof ArchiveTooLarge) return { ok: false, reason: "cap:archive", retry: false, noindex: await this.noindexAt(name, commit) };
      throw e;
    }
    const bounds = this.deps.repoBounds ?? INDEX_REPO_BOUNDS;
    let extracted = await extractRepoArchive(tgz, bounds);
    // Too much to hold at once: read it again, holding only what its items need.
    if (!extracted.ok && extracted.reason === "cap:repoKeptBytes") {
      extracted = await extractItemFiles(name, tgz, bounds, this.deps.caps ?? INDEX_CAPS, {
        topical,
        images: this.deps.images !== undefined && licenseAllowsExcerpt(meta.license),
        maxItems: this.deps.maxRepoItems ?? MAX_REPO_ITEMS,
      });
    }
    // A repo over a bound can still opt out: the marker is looked up on its own.
    if (!extracted.ok) return { ok: false, reason: extracted.reason, retry: false, noindex: await this.noindexAt(name, commit) };
    const found = findItemsInRepo(name, withUnread(extracted), { topical });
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
          const plan = planItem(name, d, licensed, extracted, this.deps.caps ?? INDEX_CAPS);
          const cover = licensed && this.deps.images ? pickCover(extracted, name, plan.path) : undefined;
          plans.push(cover ? { ...plan, cover } : plan);
        }
      }
    }
    const excluded = noindex ? [] : found.excluded.map((e) => ({ loc: itemId(name, e.path), reason: e.reason }));
    return { ok: true, meta, files: extracted.files, plans, overflow, referencedRepos: found.referencedRepos, excluded, noindex, errors: found.errors };
  }

  /**
   * Re-checks one repo and records what changed. Returns the commit now processed, "unchanged"
   * when the head matched the stored etag, "watched" when the repo is below the listing bar, or
   * undefined when nothing was settled.
   */
  async processRepo(requested: string): Promise<string | "unchanged" | "watched" | undefined> {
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
    const candidate = await this.repo.getCandidate(requested);
    const listed = candidate ? candidate.listed : Object.entries(state.locations).some(([loc, l]) => l.item === loc);
    const firstSeen = candidate?.firstSeen ?? this.at();

    let fetched: Fetched;
    let head;
    try {
      try {
        head = await this.deps.github.headCommit(name, etag);
      } catch (e) {
        if (e instanceof RateLimited) throw e;
        this.count("error:github");
        return undefined;
      }
      this.report.reposChecked++;
      if (head.status === "unchanged") return "unchanged";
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
        return undefined;
      }
      this.report.reposChanged++;
      const commit = head.commit;
      try {
        const itemMs = this.deps.itemTimeoutMs ?? ITEM_TIMEOUT_MS;
        // A wait must end well inside the item limit, or the timeout would orphan the sleeping request.
        this.capWaits(this.deps.now().getTime() + itemMs / 2);
        try {
          fetched = await withDeadline(itemMs, this.deps.signal, (signal) => this.fetchRepo(name, commit, signal, listed, firstSeen));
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
    if (fetched.ok === "watch") {
      const { meta, reason } = fetched;
      await this.repo.recordRefresh(
        new Map([[name, { head: head.commit, stars: meta.stars, pushedAt: meta.pushedAt, archived: meta.archived === true, topical: fetched.topical }]]),
        at,
      );
      await this.repo.watchCandidate(name, reason);
      this.quality.reposWatched++;
      if (listed) this.unlisted(reason, await unlistRepo(this.repo, name, reason, at));
      // No etag: once the repo meets the bar again, the walk reads it in full and revives its items.
      await save(undefined, state.locations);
      return "watched";
    }
    if (!fetched.ok) {
      this.count(reportKey(fetched.reason));
      if (fetched.retry) {
        // Transient (timeout, GitHub error): nothing durable; the old etag makes the next run retry this commit.
        await save(prev?.etag, state.locations, undefined, state.rules);
        return undefined;
      }
      if (fetched.noindex) {
        await save(head.etag, await this.applyNoindex(state.locations, at));
        return head.commit;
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
      return head.commit;
    }

    if ((await this.repo.getCrawlState(`repo-skip:${name.toLowerCase()}`))?.cursor) {
      await writeState(this.repo, `repo-skip:${name.toLowerCase()}`, at, {});
    }
    for (const err of fetched.errors) this.count(reportKey(err));
    if (fetched.overflow.length > 0) this.count("cap:repoItems", fetched.overflow.length);
    if (!fetched.noindex) this.quality.reposListed++;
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
      return head.commit;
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
    // App skills and skills in test folders are not listed (IQ-6, IQ-7). One listed before keeps its
    // location, so it is not marked missing; after the one-time judgement it is unlisted with the reason.
    for (const { loc, reason } of fetched.excluded) {
      this.count(`skip:${reason}`);
      const l = fresh ? undefined : state.locations[loc];
      if (!l || locations[loc]) continue;
      locations[loc] = l;
      if (!this.judged) continue;
      if (l.item !== loc) {
        await removeSource(this.repo, l.item, loc);
        delete locations[loc];
      } else if (await delist(this.repo, loc, reason, at)) {
        this.unlisted(reason);
        await this.releaseCopies(loc);
      }
    }
    for (const [loc, l] of Object.entries(state.locations)) {
      if (locations[loc]) continue;
      if (l.item === loc) await this.primaryMissing(loc, at);
      else await removeSource(this.repo, l.item, loc);
    }
    // A location of this repo was released while the repo was processed: leave the etag so the next run re-judges it.
    await save(this.released.has(name.toLowerCase()) ? undefined : head.etag, locations);
    return head.commit;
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
      this.itemsAdded++;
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
 * One crawl run. Order: the sweep, in the share of the run kept for it; a batched check of
 * known repos (seeds, marketplace references, search finds); a walk of those that changed,
 * most stars first, holding back search finds while the wide-crawl gate is closed; then the
 * MCP Registry, which uses no GitHub budget, runs even after a rate-limit stop, and has the
 * MCP_SHARE_MS before the last MCP_PACKAGES_SHARE_MS, which go to MCP servers' npm packages.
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
  await crawler.loadGate();
  await crawler.loadJudged();
  await crawler.rereadOnNewCaps();
  if ((deps.sweepQueries ?? SWEEP_QUERIES).length > 0) {
    crawler.phaseEnd = started + Math.min(deps.searchShareMs ?? SEARCH_SHARE_MS, deps.deadlineMs / 2);
    crawler.capWaits();
    await crawler.sweep();
    crawler.phaseEnd = undefined;
  }
  const registryEnd = started + deps.deadlineMs - Math.min(MCP_PACKAGES_SHARE_MS, deps.deadlineMs / 10);
  if (crawler.runOver()) stopped = "deadline";
  else {
    crawler.phaseEnd = registryEnd - Math.min(MCP_SHARE_MS, deps.deadlineMs / 4);
    crawler.capWaits();
    try {
      await crawler.walkRepos(deps.now().getTime() + (deps.refreshShareMs ?? REFRESH_SHARE_MS));
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      stopped = e.reason === "rate-limit" ? "rate-limit" : "deadline";
    }
    crawler.phaseEnd = undefined;
  }
  report.itemsAdded = crawler.itemsAdded;
  report.quality = crawler.quality;
  report.listed = await deps.repo.listedFreshness(new Date(deps.now().getTime() - LISTED_OVERDUE_MS).toISOString());
  if (crawler.gateClosed()) report.wideGateClosed = true;

  // The walk may have used its share of the run; the registry has what is left of it.
  if (!crawler.runOver()) {
    crawler.phaseEnd = registryEnd;
    const mcp = await crawlMcp({
      repo: deps.repo,
      fetch: deps.fetch,
      at: crawler.at(),
      signal: deps.signal,
      deadlineHit: () => crawler.deadlineHit(),
      count: (key, n) => crawler.count(key, n),
      judged: crawler.judged,
      unlisted: (reason) => crawler.unlisted(reason),
    });
    crawler.phaseEnd = undefined;
    report.mcp = mcp.mcp;
    if (mcp.stoppedByDeadline) stopped = "deadline";
    // Stars first: they decide which packages are read.
    await deps.repo.copyRepoFacts();
    report.mcpPackages = (
      await readMcpPackages({ repo: deps.repo, blobs: deps.blobs, fetch: deps.fetch, at: crawler.at(), signal: deps.signal, deadlineHit: () => crawler.deadlineHit(), count: (key, n) => crawler.count(key, n) })
    ).stored;
  } else if (stopped === undefined) stopped = "deadline";
  await deps.repo.copyRepoFacts();
  const copiesStarted = deps.now().getTime();
  await deps.repo.markCopies();
  report.markCopiesMs = deps.now().getTime() - copiesStarted;
  await writeState(deps.repo, MARK_COPIES_KEY, crawler.at(), { cursor: String(report.markCopiesMs) });
  await sweep();
  return finish(stopped);
}

/** A plugin listed by its own repo's marketplace.json installs as <name>@<marketplace> after adding that repo. */
function installFor(plan: PlannedItem, repo: string): Pick<Item, "install"> {
  if (plan.kind !== "plugin" || plan.marketplace === undefined) return {};
  const install = pluginInstall(repo, plan.marketplace, plan.name);
  return install ? { install } : {};
}
