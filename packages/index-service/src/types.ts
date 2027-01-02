import type { SecurityReport } from "@harness-kit/shared";
import type { ItemInstall } from "./install.js";

export type ItemKind = "plugin" | "skill" | "workflow" | "mcp-server";
export type ItemStatus = "active" | "missing" | "delisted";

export interface Item {
  /** `gh:<owner>/<repo>`, `gh:<owner>/<repo>/<path>` or `mcp:<registry name>`. Never includes the commit. */
  id: string;
  kind: ItemKind;
  name: string;
  description: string;
  repo?: string;
  path?: string;
  sources: string[];
  license?: string;
  stars?: number;
  firstSeen: string;
  lastActivity?: string;
  status: ItemStatus;
  delistReason?: string;
  excerpt?: string;
  /** Our copy of the listing's picture (src/covers.ts). */
  cover?: ItemCover;
  /** The last crawl of this item hit a deterministic cap; no version was recorded for that commit. */
  lastSkip?: ItemSkip;
  /** Topic tags derived from name and description (src/topics.ts). Read-only: computed by the store, never written. */
  tags?: string[];
  /** Validated install facts (src/install.ts), when the crawler found any. */
  install?: ItemInstall;
  /** The listed item with the same installed files, when this one is not it. Written by markCopies. */
  copyOf?: string;
  /** How many items share these installed files, when this is the listed one and there are more. */
  copies?: number;
}

export interface ItemCover {
  /** Keys in the image store. */
  key: string;
  licenseKey: string;
  url: string;
  licenseUrl: string;
  /** SPDX id and `owner/name` of the repo the picture came from. */
  license: string;
  repo: string;
}

export interface ItemSkip {
  reason: string;
  commit?: string;
  at: string;
}

export interface Version {
  itemId: string;
  /** Folder digest: sha256, lowercase hex. */
  digest: string;
  commit?: string;
  /** Digest over installed files only: everything except top-level README*, CHANGELOG* and .github/. */
  installedDigest: string;
  files: number;
  indexedAt: string;
}

export interface ScanRecord {
  itemId: string;
  digest: string;
  report: SecurityReport;
  label: string;
}

export interface ScanJob {
  itemId: string;
  digest: string;
  archiveKey: string;
  /** Times this job has been claimed, including this claim. */
  attempts: number;
}

export type IndexEventType = "new-item" | "new-version" | "delisted" | "blocked" | "unblocked" | "missing";

export interface IndexEvent {
  seq: number;
  at: string;
  type: IndexEventType;
  itemId: string;
  digest?: string;
  reason?: string;
}

export interface BlockEntry {
  itemId: string;
  digest?: string;
  reason: string;
  at: string;
}

export interface CrawlState {
  key: string;
  etag?: string;
  cursor?: string;
  updatedAt: string;
}

/** `mcp`: named only by an MCP registry entry. Checked for the bar, never walked; any other source replaces it. */
export type CandidateSource = "seed" | "reference" | "search" | "known" | "mcp";

/** Repo skips a later reader can get past, so those repos are queued ahead of the rest. */
export const SIZE_SKIPS = ["cap:archive", "cap:repoKeptBytes"] as const;

/** Item skips that larger per-item caps can lift. */
export const ITEM_SIZE_SKIPS = ["cap:maxFiles", "cap:maxFileBytes", "cap:maxTotalBytes", "cap:repoKeptBytes"] as const;

/** A repo to walk, as pendingCandidates lists it. */
export interface Candidate {
  name: string;
  stars?: number;
  /** Head commit at the last check, when known. */
  head?: string;
  /** Found by search and never walked to the end: what the wide-crawl gate holds back. */
  newFind?: boolean;
  /** Holds something skipped for its size and not read since: walked in turn with the other repos. */
  unread?: boolean;
  /** When the index first saw the repo. */
  firstSeen?: string;
  /** Walked before and not watched since: its items are listed. */
  listed?: boolean;
}

/** What the index knows of one repo for the listing bar (src/crawl/bar.ts). */
export interface CandidateInfo {
  name: string;
  source: CandidateSource;
  firstSeen: string;
  /** Set once the batched check (or a walk) has seen the repo. */
  checked: boolean;
  /** GitHub said the repo does not exist at the last answer. */
  gone?: boolean;
  stars?: number;
  pushedAt?: string;
  archived: boolean;
  /** Carries one of the topics the sweep searches; unknown until checked. */
  topical?: boolean;
  /** Why it is watched and not walked; absent when it is walked. */
  watch?: BarReasonName;
  listed: boolean;
}

export type BarReasonName = "below-bar" | "quiet" | "archived" | "curated";

/** A repo whose watch reason the judge changed. */
export interface WatchChange {
  name: string;
  from: BarReasonName | null;
  to: BarReasonName | null;
  /** Its items were listed before the change. */
  wasListed: boolean;
}

/** What one batched check found: null head for an empty repo; the whole entry null when gone. */
/** One range of a sweep query: file sizes in bytes for code search, days since 1970 for repo search. */
export interface SweepSlice {
  query: string;
  lo: number;
  hi: number;
  /** Next page to read, from 1. */
  page: number;
  /** Results GitHub reported for the range, once read. */
  total?: number;
  /** truncated: a range that cannot be split further and holds more than a search returns. */
  state: "pending" | "done" | "truncated";
  updatedAt: string;
}

/** What an operator sees before lifting the wide-crawl gate. */
export interface CostReport {
  databaseBytes: number;
  versions: number;
  scanQueue: number;
  /** Oldest queued scan, when any. */
  oldestQueued?: string;
}

export interface RepoHead {
  head: string | null;
  stars: number;
  /** Last push, when the check returned one. */
  pushedAt?: string;
  archived?: boolean;
  /** The repo's topics, as GitHub returned them. */
  topics?: string[];
  /** Carries one of the topics the sweep searches (the crawl sets it from `topics`). */
  topical?: boolean;
  /** GitHub answered NOT_FOUND; the other fields say nothing. */
  gone?: boolean;
}

export interface Flags {
  crawlPaused: boolean;
  firstPartyOnly: boolean;
}

export type FlagName = keyof Flags;

export interface SearchQuery {
  q?: string;
  kind?: ItemKind;
  /** Only the item with this id and the items below it: id equals scope or starts with `scope/`. */
  idScope?: string;
  /** One topic tag from TOPICS. */
  tag?: string;
  /** Only plugins whose current version holds this. */
  contains?: ContentFilter;
  /** popular (default): name match, stars, recent activity. new: first seen. recent: last activity. */
  sort?: SearchSort;
  limit: number;
  offset: number;
}

export type SearchSort = "popular" | "new" | "recent";

/** The plugin contents search can filter on: the ones with no listing of their own. */
export const CONTENT_FILTERS = ["mods", "commands", "agents", "hooks"] as const;
export type ContentFilter = (typeof CONTENT_FILTERS)[number];

export interface ContentCounts {
  /** Listed plugins holding each. */
  counts: Record<ContentFilter, number>;
  /** Listed plugins whose current version has no recorded contents. */
  unchecked: number;
}

export interface TagCountQuery {
  kind?: ItemKind;
  idScope?: string;
}

/** The stored scan of an item's current version, without the findings. */
export interface ScanSummary {
  itemId: string;
  digest: string;
  label: string;
  /** The report's scan_status as stored: passed, warnings, failed or not_scanned. */
  status: string;
}

export type SignatureKind = "version" | "blocklist";

export interface StoredSignature {
  kind: SignatureKind;
  /** `<itemId>|<digest>` for a version, `blocklist` for the blocklist. */
  subject: string;
  keyId: string;
  /** The record that was signed. */
  payload: unknown;
  /** Base64 DER ECDSA signature. */
  signature: string;
  signedAt: string;
}

/** A scanned version of a listed item: what the signer needs to build a version record. */
export interface SignableVersion {
  item: Item;
  version: Version;
  scanLabel: string;
  /** The report's scan_status as stored: passed, warnings, failed or not_scanned. */
  scanStatus: string;
  criticalCount: number;
  warningCount: number;
  scannedFiles: number;
  totalFiles: number;
}

/** One page of the unsigned-version listing. */
export interface UnsignedVersionPage {
  versions: SignableVersion[];
  /** The highest `n` the page examined, signed or not: the next page's `after`. Null when no version lies past `after`. */
  last: number | null;
}

export type Exposure = "runs-commands" | "network" | "files" | "environment" | "none-found" | "unknown";
export type Evidence = "blocked" | "flagged" | "no-findings" | "not-scanned";
export type SourceTier = "archived-or-quiet" | "official" | "known-publisher" | "not-curated" | "not-checked";

/** One item's security badges (specs/index-security). Reviewed and Labelled arrive with the review store. */
export interface SecuritySignal {
  itemId: string;
  /** The current version's digest; absent for an entry with none (MCP). */
  digest?: string;
  exposure: Exposure;
  evidence: Evidence;
  source: SourceTier;
  /** Has a remote endpoint: a flag beside Exposure, not a tier. */
  remote: boolean;
  /** Why each badge says what it says, as `<badge>:<code>`. */
  reasons: string[];
  computedAt: string;
}

export interface McpOffers {
  remotes: number;
  packages: number;
}

/** One change of a tier or the remote flag. */
export interface SignalChange {
  itemId: string;
  was: SignalTiers;
  now: SignalTiers;
}

export type SignalTiers = Pick<SecuritySignal, "exposure" | "evidence" | "source" | "remote">;

/** The stored data a signal is computed from. */
export interface SignalInput {
  item: Item;
  digest?: string;
  /** The current version's stored scan, when there is one. */
  scan?: {
    status: string;
    permissionsKnown: boolean;
    access?: { shell?: string; network?: string; files?: string; env?: string };
    /** What the manifest declares or the scan's own findings show, beside the capability facts. */
    declared?: { network: boolean; files: boolean; env: boolean };
  };
  /** A blocklist entry covers the item or its current version. */
  blocked: boolean;
  /** The item's repo as the crawl last checked it. */
  repo?: { checked: boolean; archived: boolean; gone?: boolean; pushedAt?: string };
  /** How many remotes and packages the registry lists for an MCP entry, usable or not. */
  offers?: McpOffers;
}
