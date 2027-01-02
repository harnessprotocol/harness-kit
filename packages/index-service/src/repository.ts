import type { BlockEntry, CrawlState, FlagName, Flags, IndexEvent, Item, ItemStatus, ScanJob, ScanRecord, ScanSummary, SearchQuery, TagCountQuery, SignatureKind, UnsignedVersionPage, McpOffers, SecuritySignal, SignalChange, SignalInput, StoredSignature, Version, ItemKind, ContentCounts, Candidate, CandidateInfo, CandidateSource, BarReasonName, WatchChange, RepoHead, SweepSlice, CostReport } from "./types.js";

/**
 * Which repos a batched check asks about: listed repos (ListedFreshness), those never checked, and the
 * rest (watched, held back, or known from the MCP Registry). Every repo is in exactly one.
 */
export type RefreshLane = "listed" | "new" | "rest";

export interface ListedFreshness {
  /** Repos walked and not watched since: any items they hold are listed. Some hold none. */
  repos: number;
  /** Of those, the ones not checked since the cutoff. One never checked counts from its last walk, which asks GitHub too. */
  overdue: number;
}

export interface IndexRepository {
  upsertItem(item: Item): Promise<void>;
  getItem(id: string): Promise<Item | null>;
  /**
   * Active items only. Popular order: exact name, then the query as whole words in the name, then
   * the item's repo, then every query word somewhere in the name; within each, stars, a listed
   * vendor's own MCP server and recent activity.
   */
  searchItems(q: SearchQuery): Promise<{ items: Item[]; total: number }>;
  /** Active items per topic tag, tags with none left out. */
  tagCounts(q: TagCountQuery): Promise<Array<{ tag: string; count: number }>>;
  /** Over listed plugins, copies hidden as in search. */
  contentCounts(q: { idScope?: string }): Promise<ContentCounts>;
  /** Active items per kind, kinds with none left out. */
  kindCounts(q: { idScope?: string }): Promise<Partial<Record<ItemKind, number>>>;
  /** When the newest event was written, or null with none: the index's last change. */
  lastEventAt(): Promise<string | null>;
  /** Returns false when the digest is already present for the item. */
  addVersion(v: Version): Promise<boolean>;
  latestVersion(itemId: string): Promise<Version | null>;
  getVersion(itemId: string, digest: string): Promise<Version | null>;
  /** Newest insertion first. */
  listVersions(itemId: string, limit: number): Promise<Version[]>;
  /**
   * The digest of the item's current version: the digest of its newest new-item or new-version
   * event, since latestVersion is stale after a revert. new-item counts so that a repo
   * re-registered under a known name never keeps the old owner's version current. With no such
   * event, the most recent version by insertion. Null when the item has neither, and for an MCP
   * server with a `lastSkip`: its stored versions are not the package version it names now.
   */
  currentDigest(itemId: string): Promise<string | null>;
  /**
   * Gives each MCP server the stars and last push its GitHub repo had at the last check. Only a
   * server whose registry name proves the repo's owner has a repo. Returns how many changed.
   */
  copyRepoFacts(): Promise<number>;
  /**
   * Recomputes which item of each set of identical installed files is listed. Searches and counts
   * with no idScope leave the others out. Returns how many items changed.
   */
  markCopies(): Promise<number>;
  /**
   * The active items of the same kind whose current installed files are identical to this item's,
   * itself included, listed one first. Empty when it has no version.
   */
  copiesOf(itemId: string, idScope?: string): Promise<Item[]>;
  /** One current, key-specific version lookup per result page. */
  kitVersions(ids: string[], keyId: string): Promise<Map<string, { blocked: boolean; record: unknown }>>;
  /** Scan label and status of each listed item's current version. Items with no scan are left out. */
  currentScanSummaries(itemIds: string[]): Promise<ScanSummary[]>;
  appendEvent(e: Omit<IndexEvent, "seq">): Promise<IndexEvent>;
  eventsSince(seq: number, limit: number): Promise<IndexEvent[]>;
  /**
   * Stores a scan, replacing the version's previous one, except that a not_scanned result never
   * replaces a real one. Postgres also requires the version to be queued to replace.
   */
  putScan(scan: ScanRecord): Promise<void>;
  getScan(itemId: string, digest: string): Promise<ScanRecord | null>;
  /** The most recently stored real result for another version of the item. */
  previousScan(itemId: string, digest: string): Promise<ScanRecord | null>;
  enqueueScan(itemId: string, digest: string, archiveKey: string): Promise<void>;
  /**
   * Hands each queued job to exactly one caller, or returns null when none is waiting.
   * A job whose claim is older than the stale window (default 15 minutes) counts as
   * abandoned and is handed out again.
   */
  claimScan(): Promise<ScanJob | null>;
  /** Removes a finished job from the queue. A job that is not queued is ignored. */
  completeScan(itemId: string, digest: string): Promise<void>;
  block(entry: BlockEntry): Promise<void>;
  /**
   * Adds the entry unless one exists for (itemId, digest-or-none); never changes one. Returns true
   * when added. The crawler's only blocklist write (upstream removals, SR-20).
   */
  addBlock(entry: BlockEntry): Promise<boolean>;
  /** Whether an entry blocks every version of the item (one with no digest). */
  hasBlock(itemId: string): Promise<boolean>;
  /** Removes the entry for (itemId, digest-or-none). Returns false when there was none. */
  unblock(itemId: string, digest?: string): Promise<boolean>;
  blocklist(): Promise<BlockEntry[]>;
  /** Item counts by status, with every status present. */
  countItemsByStatus(): Promise<Record<ItemStatus, number>>;
  /**
   * Adds repos not yet known. A repo added as a seed becomes one even when known already; a
   * search find a marketplace references becomes a reference, so the wide-crawl gate never holds it.
   */
  addCandidates(names: string[], source: CandidateSource, at: string): Promise<void>;
  /** Repos of one lane not checked since `before`, never-checked first, then oldest check first, at most `limit`. */
  candidatesToRefresh(lane: RefreshLane, before: string, limit: number): Promise<string[]>;
  /** How many repos are listed, and how many of those were not checked since `before`. */
  listedFreshness(before: string): Promise<ListedFreshness>;
  /** Stores each check (keyed by name, any case); a null result means the repo is gone. */
  recordRefresh(results: Map<string, RepoHead | null>, at: string): Promise<void>;
  /**
   * Re-judges every checked repo by the listing bar (src/crawl/bar.ts `verdict`) at `now`, and
   * stores why each is watched. `judged`: the one-time judgement has run, so listed repos may be
   * unlisted. Returns the repos whose reason changed, and how many are watched in all.
   */
  judgeCandidates(now: string, judged: boolean): Promise<{ changes: WatchChange[]; watched: number }>;
  /** Marks a repo watched for `reason`, so it is not walked until the judge clears it. */
  watchCandidate(name: string, reason: BarReasonName): Promise<void>;
  getCandidate(name: string): Promise<CandidateInfo | null>;
  /** Active items with an id above `after` (code-unit order), at most `limit`. */
  activeItemsAfter(after: string, limit: number): Promise<Item[]>;
  /**
   * Listed MCP servers whose npm package at a fixed version is still to be read, most stars first:
   * never read, renamed or updated since (`pkg:changed`), or failed (`pkg:error`) before `retryBefore`.
   */
  mcpPackagesToRead(limit: number, retryBefore: string): Promise<Item[]>;
  /** What each active item's signal is computed from, for ids above \`after\` as activeItemsAfter orders them. */
  signalInputsAfter(after: string, limit: number): Promise<SignalInput[]>;
  /** Replaces each item's signal, adding a history row where a tier or the remote flag changed. */
  putSignals(signals: SecuritySignal[]): Promise<void>;
  getSignal(itemId: string): Promise<SecuritySignal | null>;
  /** The item's recorded changes, oldest first. */
  signalHistory(itemId: string): Promise<SignalChange[]>;
  /** Replaces what the MCP Registry lists for a stored item. */
  putMcpOffers(itemId: string, offers: McpOffers): Promise<void>;
  /**
   * Repos to walk: head unknown, head not yet processed under `rules`, or etag cleared; a repo
   * whose last walks failed waits `fails` × `backoffMs` after the last one. Watched repos and
   * repos only an MCP entry names are left out. Most stars first, then least recently walked,
   * in two queues that take turns: repos to read again for their size (the repo or a plugin in it was
   * skipped for a size limit, its etag is gone and no walk failed since), then all others. At most `limit`.
   */
  pendingCandidates(rules: number, limit: number, now: string, backoffMs: number, holdNewFinds?: boolean): Promise<Candidate[]>;
  /**
   * Notes a walk; with `done`, the commit now processed under `rules`. A failed walk (nothing
   * settled) adds one to the repo's fails; any other resets them.
   */
  markWalked(name: string, done: string | undefined, rules: number, at: string, failed?: boolean): Promise<void>;
  /** Forgets a repo, unless it is a seed. */
  removeCandidate(name: string): Promise<void>;
  /** The sweep slice to read next for `query`: the lowest pending range, or null. */
  nextSweepSlice(query: string): Promise<SweepSlice | null>;
  /** When `query`'s last slice was settled; null when it has none. Ask only with none pending. */
  sweepFinishedAt(query: string): Promise<string | null>;
  /** Drops `query`'s slices and starts a new cycle with one range. */
  startSweep(query: string, lo: number, hi: number, at: string): Promise<void>;
  /** Writes slices, replacing any with the same query and lo (a split's first part replaces its parent). */
  putSweepSlices(slices: SweepSlice[]): Promise<void>;
  /** Database size, versions and scan backlog, for the operator. */
  costReport(): Promise<CostReport>;
  getCrawlState(key: string): Promise<CrawlState | null>;
  putCrawlState(state: CrawlState): Promise<void>;
  /** Notes a file written to the image store for an item. */
  /** Recording a key again only moves its time forward. */
  recordCover(key: string, itemId: string, at: string): Promise<void>;
  /** Removes the cover from items that are not active or had it hidden. */
  clearUnusableCovers(): Promise<void>;
  /** Removes one item's cover and nothing else of it. */
  clearCover(itemId: string): Promise<void>;
  /** Files recorded before `before` that no active item's cover uses, oldest first, at most `limit`. */
  staleCovers(limit: number, before: string): Promise<string[]>;
  forgetCover(key: string): Promise<void>;
  /** Drops every repo's stored etag, so the next crawls read each repo again. Returns how many. */
  clearRepoEtags(): Promise<number>;
  /** Clears the etag of every repo with an active plugin last skipped for an ITEM_SIZE_SKIPS reason. Returns how many. */
  clearSizeSkippedEtags(): Promise<number>;
  /**
   * Inserts or replaces the signature for (kind, subject, keyId). A version signature is stored
   * only while its item exists and is not delisted: returns false, storing nothing, otherwise.
   */
  putSignature(sig: StoredSignature): Promise<boolean>;
  getSignature(kind: SignatureKind, subject: string, keyId: string): Promise<StoredSignature | null>;
  /**
   * Versions that have a scan record, belong to an item that is not delisted, and have no current
   * version signature for `keyId`, in `n` (insertion) order. Examines only the first `window`
   * versions with `n` above `after` (all of them when no window is given), so a page costs its
   * window, not every row before it. Pass the page's `last` as the next `after`.
   */
  listUnsignedVersions(keyId: string, after?: number, window?: number): Promise<UnsignedVersionPage>;
  getFlags(): Promise<Flags>;
  setFlag(name: FlagName, value: boolean): Promise<void>;
}
