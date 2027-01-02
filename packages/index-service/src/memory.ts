import { readInstall, scannedPackage } from "./install.js";
import { namePatterns, queryText, requiredWords, words, type NamePatterns } from "./text.js";
import { scanStatusOf } from "./signing.js";
import type { IndexRepository, ListedFreshness, RefreshLane } from "./repository.js";
import { topicTags } from "./topics.js";
import { verdict } from "./crawl/bar.js";
import { curatedRepo, isVendorName, VENDOR_WEIGHT } from "./crawl/curation.js";
import type { SecurityReport } from "@harness-kit/shared";
import { type McpOffers, type SecuritySignal, type SignalChange, type SignalInput, type ContentFilter, type BlockEntry, type CrawlState, type FlagName, type Flags, type IndexEvent, type Item, type ItemStatus, type ScanJob, type ScanRecord, type ScanSummary, type SearchQuery, type SignableVersion, type UnsignedVersionPage, type TagCountQuery, type SignatureKind, type StoredSignature, type Version, type ItemKind, type ContentCounts, type Candidate, type CandidateInfo, type CandidateSource, type BarReasonName, type WatchChange, type RepoHead, type SweepSlice, type CostReport, CONTENT_FILTERS, ITEM_SIZE_SKIPS, SIZE_SKIPS } from "./types.js";

const EVENT_TYPES = new Set<string>(["new-item", "new-version", "delisted", "blocked", "unblocked", "missing"]);

/** What a search looks through. The same words as SEARCH_WORDS_SQL in src/postgres.ts. */
function searchWords(item: Item): string {
  const name = item.kind === "mcp-server" ? item.name.replace(/^(io\.github|[^./]+)\./i, "") : item.name;
  return words(`${name} ${item.repo ?? ""} ${item.description}`);
}

/** How well an item's name or repo matches a query. The same points as in src/postgres.ts. */
function namePoints(item: Item, patterns: NamePatterns): number {
  const test = (pattern: string, text: string) => new RegExp(pattern, "i").test(text);
  const named = (p: { name: string; mcp: string }) => test(item.kind === "mcp-server" ? p.mcp : p.name, item.name);
  if (named(patterns.exact)) return 1000;
  if (named(patterns.phrase)) return 100;
  if (item.repo !== undefined && test(patterns.repo, item.repo)) return 60;
  return patterns.each.length > 0 && patterns.each.every(named) ? 40 : 0;
}

export interface MemoryIndexOptions {
  /** A claim older than this is handed out again. Default 15 minutes. */
  staleClaimMs?: number;
  /** Clock in epoch milliseconds, for tests. */
  now?: () => number;
}

/** The one fixed URL of an MCP server with no package, as MARK_COPIES_SQL reads it. */
function remoteUrl(item: Item): string | undefined {
  const install = item.kind === "mcp-server" ? readInstall(item.install) : undefined;
  if (install?.kind !== "mcp" || install.remotes.length !== 1 || install.packages.length > 0) return undefined;
  const url = install.remotes[0]!.url;
  return url.includes("{") ? undefined : url;
}
const remoteKey = (item: Item): string | undefined => {
  const url = remoteUrl(item);
  return url === undefined ? undefined : `url:${url}`;
};
/** Whether the item's publisher domain serves its URL. */
function ownsRemote(item: Item): boolean {
  const url = remoteUrl(item);
  if (url === undefined) return false;
  const domain = item.id.slice("mcp:".length).split("/")[0]!.split(".").reverse().join(".").toLowerCase();
  const host = (url.split("://")[1] ?? "").split("/")[0]!.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** Which of a set of copies is listed: most stars, then first indexed, then id. */
function canonical(a: Item, b: Item): number {
  return (
    (b.stars ?? -1) - (a.stars ?? -1) ||
    Date.parse(a.firstSeen) - Date.parse(b.firstSeen) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Whether a signed version record still states the stored scan's results. */
function statesScan(payload: unknown, scan: ScanRecord): boolean {
  const p = payload as Record<string, unknown>;
  return (
    p.scanLabel === scan.label &&
    p.scanStatus === scanStatusOf(scan.report.scan_status) &&
    p.criticalCount === scan.report.critical_count &&
    p.warningCount === scan.report.warning_count &&
    p.scannedFiles === scan.report.scanned_files &&
    p.totalFiles === scan.report.total_files
  );
}

/** True when `contents` counts `type` above zero, as the Postgres query decides it: numbers only. */
const holds = (contents: Record<string, unknown> | undefined, type: ContentFilter): boolean => {
  const count = contents?.[type];
  return typeof count === "number" && count > 0;
};

interface MemoryCandidate {
  name: string;
  source: CandidateSource;
  seq: number;
  discoveredAt: string;
  stars?: number;
  head?: string;
  gone?: boolean;
  done?: string;
  rules?: number;
  checkedAt?: string;
  walkedAt?: string;
  fails: number;
  pushedAt?: string;
  archived?: boolean;
  topical?: boolean;
  watch?: BarReasonName;
}

/** Walked before, not watched since, and walkable at all: its items are listed. */
const isListed = (c: MemoryCandidate): boolean => c.done !== undefined && c.watch === undefined && c.source !== "mcp";

export class MemoryIndexRepository implements IndexRepository {
  private readonly staleClaimMs: number;
  private readonly now: () => number;

  constructor(options: MemoryIndexOptions = {}) {
    this.staleClaimMs = options.staleClaimMs ?? 900_000;
    this.now = options.now ?? Date.now;
  }

  private items = new Map<string, Item>();
  private covers = new Map<string, { itemId: string; at: string }>();

  async recordCover(key: string, itemId: string, at: string): Promise<void> {
    this.covers.set(key, { itemId: this.covers.get(key)?.itemId ?? itemId, at });
  }

  async clearCover(itemId: string): Promise<void> {
    const item = this.items.get(itemId);
    if (!item?.cover) return;
    const { cover: _cover, ...bare } = item;
    this.items.set(itemId, bare);
  }

  async clearUnusableCovers(): Promise<void> {
    for (const [id, item] of this.items) {
      if (item.cover && (item.status !== "active" || this.crawl.get(`nocover:${id}`)?.cursor === "1")) await this.clearCover(id);
    }
  }

  async staleCovers(limit: number, before: string): Promise<string[]> {
    const used = (key: string, itemId: string) => {
      const item = this.items.get(itemId);
      return item?.status === "active" && (item.cover?.key === key || item.cover?.licenseKey === key);
    };
    return [...this.covers]
      .filter(([key, c]) => c.at < before && !used(key, c.itemId))
      .sort((a, b) => (a[1].at < b[1].at ? -1 : 1))
      .map(([key]) => key)
      .slice(0, limit);
  }

  async forgetCover(key: string): Promise<void> {
    this.covers.delete(key);
  }

  async clearRepoEtags(): Promise<number> {
    let n = 0;
    for (const [key, state] of this.crawl) {
      if (!key.startsWith("repo:") || state.etag === undefined) continue;
      const { etag: _etag, ...rest } = state;
      this.crawl.set(key, rest);
      n++;
    }
    return n;
  }

  /** Lowercased names of repos with an active plugin last skipped for an ITEM_SIZE_SKIPS reason. */
  private sizeSkippedRepos(): Set<string> {
    const reasons: readonly string[] = ITEM_SIZE_SKIPS;
    const repos = new Set<string>();
    for (const i of this.items.values()) {
      if (i.status === "active" && i.kind === "plugin" && i.repo !== undefined && i.lastSkip && reasons.includes(i.lastSkip.reason)) repos.add(i.repo.toLowerCase());
    }
    return repos;
  }

  async clearSizeSkippedEtags(): Promise<number> {
    let n = 0;
    for (const repo of this.sizeSkippedRepos()) {
      const key = `repo:${repo}`;
      const state = this.crawl.get(key);
      if (state?.etag === undefined) continue;
      const { etag: _etag, ...rest } = state;
      this.crawl.set(key, rest);
      n++;
    }
    return n;
  }

  private marks = new Map<string, { copyOf?: string; copies: number }>();
  private versions = new Map<string, Version[]>();
  /** Each version's `n`, as Postgres's bigserial gives it: insertion order across all items. */
  private versionN = new Map<string, number>();
  private nextVersionN = 1;
  private scans = new Map<string, ScanRecord>();
  private queue: Array<ScanJob & { claimedAt: number | null }> = [];
  private events: IndexEvent[] = [];
  private blocks = new Map<string, BlockEntry>();
  private signatures = new Map<string, StoredSignature>();
  private crawl = new Map<string, CrawlState>();
  private candidates = new Map<string, MemoryCandidate>();
  private candidateSeq = 0;
  private slices = new Map<string, SweepSlice>();
  private flags: Flags = { crawlPaused: false, firstPartyOnly: false };

  async upsertItem(item: Item): Promise<void> {
    const existing = this.items.get(item.id);
    // Like the generated column in Postgres: tags are derived here, never taken from the caller.
    const { tags: _ignored, ...rest } = item;
    this.items.set(item.id, { ...rest, firstSeen: existing?.firstSeen ?? item.firstSeen, tags: topicTags(item.name, item.description) });
  }

  async getItem(id: string): Promise<Item | null> {
    const item = this.items.get(id);
    return item ? this.marked(item) : null;
  }

  async searchItems(q: SearchQuery): Promise<{ items: Item[]; total: number }> {
    const query = queryText(q.q);
    const required = requiredWords(query);
    const patterns = namePatterns(query);
    const recentCutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
    const scored: Array<{ item: Item; score: number }> = [];
    for (const item of this.items.values()) {
      if (item.status !== "active") continue;
      if (q.kind && item.kind !== q.kind) continue;
      if (q.idScope !== undefined && item.id !== q.idScope && !item.id.startsWith(`${q.idScope}/`)) continue;
      if (q.tag !== undefined && !item.tags?.includes(q.tag)) continue;
      if (q.idScope === undefined && this.marks.get(item.id)?.copyOf !== undefined) continue;
      if (q.contains !== undefined) {
        const contents = item.kind === "plugin" ? await this.currentContents(item.id) : undefined;
        if (!holds(contents, q.contains)) continue;
      }
      if (query !== "") {
        const held = new Set(searchWords(item).split(" "));
        const holdsAll = (wanted: string) => wanted !== "" && wanted.split(" ").every((w) => held.has(w));
        const { all, registry } = required;
        if (!holdsAll(all) && !(registry && item.kind === "mcp-server" && item.name.toLowerCase().startsWith(registry.name) && holdsAll(registry.words))) continue;
      }
      const mcp = item.kind === "mcp-server";
      const score =
        (patterns ? namePoints(item, patterns) : 0) +
        // An item below its repo root, and an MCP server, only shares the repo's stars.
        Math.log(1 + (item.stars ?? 0)) * (item.path === undefined && !mcp ? 1 : 0.5) +
        (mcp && isVendorName(item.name) ? VENDOR_WEIGHT : 0) +
        (item.lastActivity && Date.parse(item.lastActivity) > recentCutoff ? 1 : 0);
      scored.push({ item, score });
    }
    // Ties break by id in code-unit order, matching COLLATE "C" in Postgres.
    const byId = (a: { item: Item }, b: { item: Item }) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0);
    const time = (iso?: string) => (iso ? Date.parse(iso) : Number.NEGATIVE_INFINITY);
    if (q.sort === "new") scored.sort((a, b) => time(b.item.firstSeen) - time(a.item.firstSeen) || byId(a, b));
    else if (q.sort === "recent") scored.sort((a, b) => time(b.item.lastActivity) - time(a.item.lastActivity) || byId(a, b));
    else scored.sort((a, b) => b.score - a.score || byId(a, b));
    return {
      items: scored.slice(q.offset, q.offset + q.limit).map((s) => this.marked(s.item)),
      total: scored.length,
    };
  }

  private async currentContents(itemId: string): Promise<Record<string, unknown> | undefined> {
    const digest = await this.currentDigest(itemId);
    const scan = digest === null ? null : await this.getScan(itemId, digest);
    const contents = (scan?.report as { facts?: { contents?: unknown } } | undefined)?.facts?.contents;
    return contents && typeof contents === "object" ? (contents as Record<string, unknown>) : undefined;
  }

  async contentCounts(q: { idScope?: string }): Promise<ContentCounts> {
    const counts = Object.fromEntries(CONTENT_FILTERS.map((f) => [f, 0])) as ContentCounts["counts"];
    let unchecked = 0;
    for (const item of this.items.values()) {
      if (item.status !== "active" || item.kind !== "plugin") continue;
      if (q.idScope !== undefined && item.id !== q.idScope && !item.id.startsWith(`${q.idScope}/`)) continue;
      if (q.idScope === undefined && this.marks.get(item.id)?.copyOf !== undefined) continue;
      const contents = await this.currentContents(item.id);
      if (!contents) unchecked++;
      else for (const f of CONTENT_FILTERS) if (holds(contents, f)) counts[f]++;
    }
    return { counts, unchecked };
  }

  async copyRepoFacts(): Promise<number> {
    let changed = 0;
    for (const [id, item] of this.items) {
      const c = item.kind === "mcp-server" && item.repo !== undefined ? this.candidates.get(item.repo.toLowerCase()) : undefined;
      if (!c?.checkedAt || c.gone || (item.stars === c.stars && item.lastActivity === c.pushedAt)) continue;
      const { stars: _stars, lastActivity: _activity, ...rest } = item;
      this.items.set(id, { ...rest, ...(c.stars !== undefined ? { stars: c.stars } : {}), ...(c.pushedAt !== undefined ? { lastActivity: c.pushedAt } : {}) });
      changed++;
    }
    return changed;
  }

  async markCopies(): Promise<number> {
    const groups = new Map<string, Item[]>();
    for (const item of this.items.values()) {
      if (item.status !== "active") continue;
      const key = `${item.kind} ${(item.kind === "mcp-server" ? remoteKey(item) : await this.currentInstalled(item.id)) ?? item.id}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    let changed = 0;
    for (const group of groups.values()) {
      const shown = [...group].sort((a, b) => Number(ownsRemote(b)) - Number(ownsRemote(a)) || (b.stars ?? -1) - (a.stars ?? -1) || canonical(a, b))[0]!;
      for (const item of group) {
        const mark = item === shown ? { copies: group.length } : { copyOf: shown.id, copies: 1 };
        const old = this.marks.get(item.id) ?? { copies: 1 };
        if (old.copyOf !== mark.copyOf || old.copies !== mark.copies) changed++;
        this.marks.set(item.id, mark);
      }
    }
    return changed;
  }

  private marked(item: Item): Item {
    const mark = this.marks.get(item.id);
    return {
      ...item,
      ...(mark?.copyOf !== undefined ? { copyOf: mark.copyOf } : {}),
      ...(mark && mark.copies > 1 ? { copies: mark.copies } : {}),
    };
  }

  private async currentInstalled(itemId: string): Promise<string | undefined> {
    const digest = await this.currentDigest(itemId);
    return this.versions.get(itemId)?.find((v) => v.digest === digest)?.installedDigest;
  }

  async copiesOf(itemId: string, idScope?: string): Promise<Item[]> {
    const me = this.items.get(itemId);
    const installed = await this.currentInstalled(itemId);
    if (!me || installed === undefined) return [];
    const out: Item[] = [];
    for (const item of this.items.values()) {
      if (item.status !== "active" || item.kind !== me.kind) continue;
      if (idScope !== undefined && item.id !== idScope && !item.id.startsWith(`${idScope}/`)) continue;
      if ((await this.currentInstalled(item.id)) === installed) out.push(this.marked(item));
    }
    return out.sort(canonical);
  }

  async tagCounts(q: TagCountQuery): Promise<Array<{ tag: string; count: number }>> {
    const counts = new Map<string, number>();
    for (const item of this.items.values()) {
      if (item.status !== "active") continue;
      if (q.kind && item.kind !== q.kind) continue;
      if (q.idScope !== undefined && item.id !== q.idScope && !item.id.startsWith(`${q.idScope}/`)) continue;
      if (q.idScope === undefined && this.marks.get(item.id)?.copyOf !== undefined) continue;
      for (const t of item.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  }

  async addVersion(v: Version): Promise<boolean> {
    const list = this.versions.get(v.itemId) ?? [];
    if (list.some((existing) => existing.digest === v.digest)) return false;
    list.push({ ...v });
    this.versions.set(v.itemId, list);
    this.versionN.set(`${v.itemId}\n${v.digest}`, this.nextVersionN++);
    return true;
  }

  async latestVersion(itemId: string): Promise<Version | null> {
    const list = this.versions.get(itemId);
    const last = list?.[list.length - 1];
    return last ? { ...last } : null;
  }

  async getVersion(itemId: string, digest: string): Promise<Version | null> {
    const found = this.versions.get(itemId)?.find((v) => v.digest === digest);
    return found ? { ...found } : null;
  }

  async listVersions(itemId: string, limit: number): Promise<Version[]> {
    return [...(this.versions.get(itemId) ?? [])].reverse().slice(0, limit).map((v) => ({ ...v }));
  }

  async currentDigest(itemId: string): Promise<string | null> {
    const item = this.items.get(itemId);
    if (item?.kind === "mcp-server" && item.lastSkip) return null;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i]!;
      if (e.itemId === itemId && (e.type === "new-item" || e.type === "new-version") && e.digest !== undefined) return e.digest;
    }
    const list = this.versions.get(itemId);
    return list?.[list.length - 1]?.digest ?? null;
  }

  async kitVersions(ids: string[], keyId: string) {
    const result = new Map<string, { blocked: boolean; record: unknown }>();
    const blocks = await this.blocklist();
    for (const id of ids) {
      const digest = await this.currentDigest(id);
      const blocked = blocks.some(b => b.itemId === id && (!b.digest || b.digest === digest));
      const signed = !blocked && digest ? await this.getSignature("version", id + "|" + digest, keyId) : null;
      result.set(id, { blocked, record: signed?.payload ?? null });
    }
    return result;
  }

  private signals = new Map<string, SecuritySignal>();
  private changes: SignalChange[] = [];
  private offers = new Map<string, McpOffers>();

  async putMcpOffers(itemId: string, offers: McpOffers): Promise<void> {
    this.offers.set(itemId, { ...offers });
  }

  async signalHistory(itemId: string): Promise<SignalChange[]> {
    return structuredClone(this.changes.filter((c) => c.itemId === itemId));
  }

  async signalInputsAfter(after: string, limit: number): Promise<SignalInput[]> {
    const items = await this.activeItemsAfter(after, limit);
    const blocks = await this.blocklist();
    return Promise.all(
      items.map(async (item) => {
        const digest = await this.currentDigest(item.id);
        const scan = digest === null ? null : await this.getScan(item.id, digest);
        const report = scan?.report as (SecurityReport & { facts?: { access?: NonNullable<SignalInput["scan"]>["access"] } }) | undefined;
        const repo = item.repo === undefined ? null : await this.getCandidate(item.repo);
        const offers = this.offers.get(item.id);
        const permissions = report?.permissions;
        const declared = permissions && {
          network: permissions.network_access === true || (permissions.external_urls?.length ?? 0) > 0,
          files: permissions.file_writes === true || (permissions.filesystem_patterns?.length ?? 0) > 0,
          env: (permissions.env_var_reads?.length ?? 0) > 0,
        };
        return {
          item,
          ...(digest !== null ? { digest } : {}),
          ...(report
            ? {
                scan: {
                  status: report.scan_status,
                  permissionsKnown: report.permissions_known === true,
                  ...(report.facts?.access ? { access: report.facts.access } : {}),
                  ...(declared ? { declared } : {}),
                },
              }
            : {}),
          blocked: blocks.some((b) => b.itemId === item.id && (b.digest === undefined || b.digest === digest)),
          ...(repo
            ? { repo: { checked: repo.checked, archived: repo.archived, ...(repo.gone ? { gone: true } : {}), ...(repo.pushedAt !== undefined ? { pushedAt: repo.pushedAt } : {}) } }
            : {}),
          ...(offers ? { offers: { ...offers } } : {}),
        };
      }),
    );
  }

  async putSignals(signals: SecuritySignal[]): Promise<void> {
    for (const now of signals) {
      const was = this.signals.get(now.itemId);
      if (was && (was.exposure !== now.exposure || was.evidence !== now.evidence || was.source !== now.source || was.remote !== now.remote)) {
        const tiers = ({ exposure, evidence, source, remote }: SecuritySignal) => ({ exposure, evidence, source, remote });
        this.changes.push({ itemId: now.itemId, was: tiers(was), now: tiers(now) });
      }
      this.signals.set(now.itemId, structuredClone(now));
    }
  }

  async getSignal(itemId: string): Promise<SecuritySignal | null> {
    return structuredClone(this.signals.get(itemId) ?? null);
  }

  async currentScanSummaries(itemIds: string[]): Promise<ScanSummary[]> {
    const out: ScanSummary[] = [];
    for (const itemId of new Set(itemIds)) {
      const digest = await this.currentDigest(itemId);
      const scan = digest === null ? undefined : this.scans.get(`${itemId}\n${digest}`);
      if (digest !== null && scan) out.push({ itemId, digest, label: scan.label, status: scan.report.scan_status });
    }
    return out;
  }

  async appendEvent(e: Omit<IndexEvent, "seq">): Promise<IndexEvent> {
    if (!EVENT_TYPES.has(e.type)) throw new Error(`invalid event type: ${String(e.type)}`);
    const event: IndexEvent = { ...e, seq: this.events.length + 1 };
    this.events.push(event);
    return { ...event };
  }

  async eventsSince(seq: number, limit: number): Promise<IndexEvent[]> {
    return this.events.filter((e) => e.seq > seq).slice(0, limit).map((e) => ({ ...e }));
  }

  async kindCounts(q: { idScope?: string }): Promise<Partial<Record<ItemKind, number>>> {
    const counts: Partial<Record<ItemKind, number>> = {};
    for (const item of this.items.values()) {
      if (item.status !== "active") continue;
      if (q.idScope !== undefined && item.id !== q.idScope && !item.id.startsWith(`${q.idScope}/`)) continue;
      if (q.idScope === undefined && this.marks.get(item.id)?.copyOf !== undefined) continue;
      counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    }
    return counts;
  }

  async lastEventAt(): Promise<string | null> {
    return this.events.at(-1)?.at ?? null;
  }

  async putScan(scan: ScanRecord): Promise<void> {
    const key = `${scan.itemId}\n${scan.digest}`;
    const old = this.scans.get(key);
    // A failed rescan never overwrites a real result.
    if (old && scan.report.scan_status === "not_scanned" && old.report.scan_status !== "not_scanned") return;
    this.scans.set(key, scan);
  }

  async getScan(itemId: string, digest: string): Promise<ScanRecord | null> {
    return this.scans.get(`${itemId}\n${digest}`) ?? null;
  }

  async previousScan(itemId: string, digest: string): Promise<ScanRecord | null> {
    // Insertion order stands in for first_scanned_at: a rescan keeps its place in the map.
    const all = [...this.scans.values()];
    const own = all.findIndex((s) => s.itemId === itemId && s.digest === digest);
    return all.slice(0, own === -1 ? all.length : own).reverse().find((s) => s.itemId === itemId && s.digest !== digest && s.report.scan_status !== "not_scanned") ?? null;
  }

  async enqueueScan(itemId: string, digest: string, archiveKey: string): Promise<void> {
    if (this.queue.some((j) => j.itemId === itemId && j.digest === digest)) return;
    this.queue.push({ itemId, digest, archiveKey, claimedAt: null, attempts: 0 });
  }

  async claimScan(): Promise<ScanJob | null> {
    const now = this.now();
    const job = this.queue.find((j) => j.claimedAt === null || now - j.claimedAt > this.staleClaimMs);
    if (!job) return null;
    job.claimedAt = now;
    job.attempts++;
    return { itemId: job.itemId, digest: job.digest, archiveKey: job.archiveKey, attempts: job.attempts };
  }

  async completeScan(itemId: string, digest: string): Promise<void> {
    this.queue = this.queue.filter((j) => !(j.itemId === itemId && j.digest === digest));
  }

  async block(entry: BlockEntry): Promise<void> {
    const { digest, ...rest } = entry;
    this.blocks.set(`${entry.itemId}\n${digest ?? ""}`, { ...rest, ...(digest !== undefined ? { digest } : {}) });
  }

  async hasBlock(itemId: string): Promise<boolean> {
    return this.blocks.has(`${itemId}\n`);
  }

  async addBlock(entry: BlockEntry): Promise<boolean> {
    if (this.blocks.has(`${entry.itemId}\n${entry.digest ?? ""}`)) return false;
    await this.block(entry);
    return true;
  }

  async unblock(itemId: string, digest?: string): Promise<boolean> {
    return this.blocks.delete(`${itemId}\n${digest ?? ""}`);
  }

  async countItemsByStatus(): Promise<Record<ItemStatus, number>> {
    const counts: Record<ItemStatus, number> = { active: 0, missing: 0, delisted: 0 };
    for (const item of this.items.values()) counts[item.status]++;
    return counts;
  }

  async blocklist(): Promise<BlockEntry[]> {
    return [...this.blocks.values()].map((b) => ({ ...b }));
  }

  async addCandidates(names: string[], source: CandidateSource, at: string): Promise<void> {
    for (const name of names) {
      const key = name.toLowerCase();
      const known = this.candidates.get(key);
      if (known) {
        if (source === "seed" || (source === "reference" && known.source === "search") || (source !== "mcp" && known.source === "mcp")) known.source = source;
        continue;
      }
      this.candidates.set(key, { name, source, seq: ++this.candidateSeq, discoveredAt: at, fails: 0 });
    }
  }

  async listedFreshness(before: string): Promise<ListedFreshness> {
    const listed = [...this.candidates.values()].filter(isListed);
    return { repos: listed.length, overdue: listed.filter((c) => (c.checkedAt ?? c.walkedAt ?? c.discoveredAt) < before).length };
  }

  async candidatesToRefresh(lane: RefreshLane, before: string, limit: number): Promise<string[]> {
    const laneOf = (c: MemoryCandidate): RefreshLane => (isListed(c) ? "listed" : c.checkedAt === undefined ? "new" : "rest");
    return [...this.candidates.values()]
      .filter((c) => laneOf(c) === lane && (c.checkedAt === undefined || c.checkedAt < before))
      .sort((a, b) => (a.checkedAt ?? "").localeCompare(b.checkedAt ?? "") || a.seq - b.seq)
      .slice(0, limit)
      .map((c) => c.name);
  }

  async recordRefresh(results: Map<string, RepoHead | null>, at: string): Promise<void> {
    for (const [name, r] of results) {
      const c = this.candidates.get(name.toLowerCase());
      if (!c) continue;
      c.checkedAt = at;
      c.head = r?.head ?? undefined;
      if (r?.gone) c.gone = true;
      else if (r) {
        c.gone = false;
        c.stars = r.stars;
        if (r.pushedAt !== undefined) c.pushedAt = r.pushedAt;
        if (r.archived !== undefined) c.archived = r.archived;
        if (r.topical !== undefined) c.topical = r.topical;
      }
    }
  }

  async judgeCandidates(now: string, judged: boolean): Promise<{ changes: WatchChange[]; watched: number }> {
    const changes: WatchChange[] = [];
    let watched = 0;
    for (const c of this.candidates.values()) {
      if (c.stars !== undefined) {
        const curated = curatedRepo(c.name);
        const facts = { stars: c.stars, firstSeen: c.discoveredAt, ...(c.pushedAt !== undefined ? { pushedAt: c.pushedAt } : {}), archived: c.archived === true, ...(curated ? { curated } : {}) };
        const to = verdict(facts, isListed(c), judged, new Date(now), c.watch);
        const from = c.watch ?? null;
        if (to !== from) {
          changes.push({ name: c.name, from, to, wasListed: isListed(c) });
          if (to === null) delete c.watch;
          else c.watch = to;
        }
      }
      if (c.watch !== undefined) watched++;
    }
    return { changes, watched };
  }

  async watchCandidate(name: string, reason: BarReasonName): Promise<void> {
    const c = this.candidates.get(name.toLowerCase());
    if (c) c.watch = reason;
  }

  async getCandidate(name: string): Promise<CandidateInfo | null> {
    const c = this.candidates.get(name.toLowerCase());
    if (!c) return null;
    return {
      name: c.name,
      source: c.source,
      firstSeen: c.discoveredAt,
      checked: c.stars !== undefined,
      ...(c.gone ? { gone: true } : {}),
      ...(c.stars !== undefined ? { stars: c.stars } : {}),
      ...(c.pushedAt !== undefined ? { pushedAt: c.pushedAt } : {}),
      archived: c.archived === true,
      ...(c.topical !== undefined ? { topical: c.topical } : {}),
      ...(c.watch !== undefined ? { watch: c.watch } : {}),
      listed: isListed(c),
    };
  }

  async activeItemsAfter(after: string, limit: number): Promise<Item[]> {
    return [...this.items.values()]
      .filter((i) => i.status === "active" && i.id > after)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map((i) => this.marked(i));
  }

  async mcpPackagesToRead(limit: number, retryBefore: string): Promise<Item[]> {
    return [...this.items.values()]
      .filter((i) => {
        if (i.kind !== "mcp-server" || i.status !== "active" || !scannedPackage(i.install)) return false;
        if (!i.lastSkip) return !this.versions.get(i.id)?.length;
        return i.lastSkip.reason === "pkg:changed" || (i.lastSkip.reason === "pkg:error" && i.lastSkip.at < retryBefore);
      })
      .sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((i) => this.marked(i));
  }

  async pendingCandidates(rules: number, limit: number, now: string, backoffMs: number, holdNewFinds = false): Promise<Candidate[]> {
    const skipped = this.sizeSkippedRepos();
    const unread = (key: string) =>
      !this.crawl.get(`repo:${key}`)?.etag &&
      (skipped.has(key) || SIZE_SKIPS.some((r) => this.crawl.get(`repo-skip:${key}`)?.cursor?.includes(`"reason":"${r}"`)));
    const sorted = [...this.candidates.entries()]
      .filter(([, c]) => c.watch === undefined && c.source !== "mcp")
      .filter(([, c]) => !(holdNewFinds && c.source === "search" && c.done === undefined))
      .filter(([key, c]) => c.head === undefined || c.done !== c.head || c.rules !== rules || !this.crawl.get(`repo:${key}`)?.etag)
      .filter(([, c]) => c.fails === 0 || c.walkedAt === undefined || Date.parse(c.walkedAt) <= Date.parse(now) - c.fails * backoffMs)
      .map(([key, c]) => ({ ...c, unread: c.fails === 0 && unread(key) }))
      .sort(
        (a, b) =>
          (b.stars ?? -1) - (a.stars ?? -1) ||
          (a.walkedAt ?? "").localeCompare(b.walkedAt ?? "") ||
          a.seq - b.seq,
      );
    const again = sorted.filter((c) => c.unread);
    const rest = sorted.filter((c) => !c.unread);
    return Array.from({ length: Math.max(again.length, rest.length) }, (_, n) => [...again.slice(n, n + 1), ...rest.slice(n, n + 1)])
      .flat()
      .slice(0, limit)
      .map((c) => ({
        name: c.name,
        ...(c.stars !== undefined ? { stars: c.stars } : {}),
        ...(c.head !== undefined ? { head: c.head } : {}),
        ...(c.source === "search" && c.done === undefined ? { newFind: true } : {}),
        firstSeen: c.discoveredAt,
        listed: isListed(c),
      }));
  }

  async nextSweepSlice(query: string): Promise<SweepSlice | null> {
    const pending = [...this.slices.values()].filter((s) => s.query === query && s.state === "pending").sort((a, b) => a.lo - b.lo);
    return pending[0] ? { ...pending[0] } : null;
  }

  async sweepFinishedAt(query: string): Promise<string | null> {
    const times = [...this.slices.values()].filter((s) => s.query === query).map((s) => s.updatedAt);
    return times.length === 0 ? null : times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b));
  }

  async startSweep(query: string, lo: number, hi: number, at: string): Promise<void> {
    for (const [k, s] of this.slices) if (s.query === query) this.slices.delete(k);
    this.slices.set(`${query}\u0000${lo}`, { query, lo, hi, page: 1, state: "pending", updatedAt: at });
  }

  async putSweepSlices(slices: SweepSlice[]): Promise<void> {
    for (const s of slices) this.slices.set(`${s.query}\u0000${s.lo}`, { ...s });
  }

  async costReport(): Promise<CostReport> {
    return { databaseBytes: 0, versions: [...this.versions.values()].reduce((n, v) => n + v.length, 0), scanQueue: this.queue.length };
  }

  async markWalked(name: string, done: string | undefined, rules: number, at: string, failed = false): Promise<void> {
    const c = this.candidates.get(name.toLowerCase());
    if (!c) return;
    c.walkedAt = at;
    c.fails = failed ? c.fails + 1 : 0;
    if (done !== undefined) {
      c.done = done;
      c.rules = rules;
    }
  }

  async removeCandidate(name: string): Promise<void> {
    const c = this.candidates.get(name.toLowerCase());
    if (c && c.source !== "seed") this.candidates.delete(name.toLowerCase());
  }

  async getCrawlState(key: string): Promise<CrawlState | null> {
    const state = this.crawl.get(key);
    return state ? { ...state } : null;
  }

  async putCrawlState(state: CrawlState): Promise<void> {
    this.crawl.set(state.key, { ...state });
  }

  async putSignature(sig: StoredSignature): Promise<boolean> {
    if (sig.kind === "version") {
      const item = this.items.get(sig.subject.slice(0, sig.subject.lastIndexOf("|")));
      if (!item || item.status === "delisted") return false;
    }
    this.signatures.set(`${sig.kind}\n${sig.subject}\n${sig.keyId}`, structuredClone(sig));
    return true;
  }

  async getSignature(kind: SignatureKind, subject: string, keyId: string): Promise<StoredSignature | null> {
    const sig = this.signatures.get(`${kind}\n${subject}\n${keyId}`);
    return sig ? structuredClone(sig) : null;
  }

  async listUnsignedVersions(keyId: string, after = 0, window = Infinity): Promise<UnsignedVersionPage> {
    const rows: Array<{ n: number; itemId: string; version: Version }> = [];
    for (const [itemId, list] of this.versions) {
      for (const version of list) {
        const n = this.versionN.get(`${itemId}\n${version.digest}`)!;
        if (n > after) rows.push({ n, itemId, version });
      }
    }
    rows.sort((a, b) => a.n - b.n);
    const examined = rows.slice(0, window);
    const versions: SignableVersion[] = [];
    for (const { itemId, version } of examined) {
      const item = this.items.get(itemId);
      if (!item || item.status === "delisted") continue;
      const scan = this.scans.get(`${itemId}\n${version.digest}`);
      if (!scan) continue;
      const signed = this.signatures.get(`version\n${itemId}|${version.digest}\n${keyId}`);
      if (signed && statesScan(signed.payload, scan)) continue;
      versions.push({
        item: { ...item },
        version: { ...version },
        scanLabel: scan.label,
        scanStatus: scan.report.scan_status,
        criticalCount: scan.report.critical_count,
        warningCount: scan.report.warning_count,
        scannedFiles: scan.report.scanned_files,
        totalFiles: scan.report.total_files,
      });
    }
    return { versions, last: examined.at(-1)?.n ?? null };
  }

  async getFlags(): Promise<Flags> {
    return { ...this.flags };
  }

  async setFlag(name: FlagName, value: boolean): Promise<void> {
    this.flags[name] = value;
  }
}
