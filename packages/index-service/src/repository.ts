import type {
  BlockEntry,
  CrawlState,
  FlagName,
  Flags,
  IndexEvent,
  Item,
  ScanJob,
  ScanRecord,
  SearchQuery,
  Version,
} from "./types.js";

export interface IndexRepository {
  upsertItem(item: Item): Promise<void>;
  getItem(id: string): Promise<Item | null>;
  /** Active items only. Exact name match first, then text rank plus ln(1 + stars). */
  searchItems(q: SearchQuery): Promise<{ items: Item[]; total: number }>;
  /** Returns false when the digest is already present for the item. */
  addVersion(v: Version): Promise<boolean>;
  latestVersion(itemId: string): Promise<Version | null>;
  appendEvent(e: Omit<IndexEvent, "seq">): Promise<IndexEvent>;
  eventsSince(seq: number, limit: number): Promise<IndexEvent[]>;
  /** First write wins: the scanner role cannot update a stored scan. */
  putScan(scan: ScanRecord): Promise<void>;
  getScan(itemId: string, digest: string): Promise<ScanRecord | null>;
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
  blocklist(): Promise<BlockEntry[]>;
  getCrawlState(key: string): Promise<CrawlState | null>;
  putCrawlState(state: CrawlState): Promise<void>;
  getFlags(): Promise<Flags>;
  setFlag(name: FlagName, value: boolean): Promise<void>;
}
