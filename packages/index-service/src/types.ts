import type { SecurityReport } from "@harness-kit/shared";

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
  /** The last crawl of this item hit a deterministic cap; no version was recorded for that commit. */
  lastSkip?: ItemSkip;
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

export interface Flags {
  crawlPaused: boolean;
  firstPartyOnly: boolean;
}

export type FlagName = keyof Flags;

export interface SearchQuery {
  q?: string;
  kind?: ItemKind;
  /** Only items whose id starts with this prefix. */
  idPrefix?: string;
  /** Only the item with this id and the items below it: id equals scope or starts with `scope/`. */
  idScope?: string;
  limit: number;
  offset: number;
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
