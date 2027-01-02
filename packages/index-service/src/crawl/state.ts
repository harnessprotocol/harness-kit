import type { IndexRepository } from "../repository.js";

/**
 * Crawl bookkeeping lives in `crawl_state` rows. Keys:
 * - `repo:<owner/repo lowercased>`: etag of the last processed head, cursor = JSON RepoState
 * - `repos:discovered`, `crawl:position`: no longer written; the `candidates` table replaced them
 * - `search:<query>`: no longer written; the `sweep_slices` table replaced it
 * - `gate:wide`: cursor = items search finds have added toward WIDE_GATE_ITEMS, or "open" once
 *   `admin resume-wide` lifted the gate
 * - `caps:items`: cursor = JSON of the per-item caps the last run used (`rereadOnNewCaps`)
 * - `stats:markCopies`: cursor = milliseconds the last run's markCopies took
 * - `digest:<digest>`: cursor = id of an item that held this tree when it was indexed (dedupe);
 *   a copy joins it only while that item is active and its current version is still this tree
 * - `mcp:ids`: cursor = JSON array of MCP item ids seen
 * - `mcp:walk`: cursor = JSON WalkState (src/crawl/mcp.ts): next updated_since, last full walk, a full walk in progress
 * - `mcp:full-seen`: cursor = JSON array of MCP item ids seen since the full walk in progress began
 * - `referrers:<owner/repo lowercased>`: cursor = JSON array of marketplace repos listing it
 * - `pending-new:<item id>`: cursor "1" between writing a new item and its new-item event
 */
export const WIDE_GATE_KEY = "gate:wide";
export const CAPS_KEY = "caps:items";
export const MARK_COPIES_KEY = "stats:markCopies";
/**
 * Items search finds may add before the crawl stops walking new ones, until an operator has
 * seen the cost and runs `admin resume-wide`. Indexed repos carry on.
 */
export const WIDE_GATE_ITEMS = 5000;

export interface RepoState {
  /** Spelling used in item ids; the first one seen wins. */
  name: string;
  /** Item locations in this repo, by their own id. */
  locations: Record<string, Location>;
  /** The GitHub repo these locations came from. A different one under the same name is a new repo. */
  identity?: RepoIdentity;
  /** CRAWL_RULES the repo was last read under. */
  rules?: number;
  /** When the repo was first found gone, cleared when it answers again. */
  goneSince?: string;
}

export interface RepoIdentity {
  createdAt: string;
  /** GitHub's numeric repo id, when the API gave one. */
  id?: number;
}

/** Same repo when the numeric ids match; with either id unknown, when the creation times match. */
export function sameRepo(a: RepoIdentity, b: RepoIdentity): boolean {
  return a.id !== undefined && b.id !== undefined ? a.id === b.id : a.createdAt === b.createdAt;
}

export interface Location {
  /** The item this location is stored under: itself, or the item whose tree it duplicates. */
  item: string;
  /** Last good installed digest, kept for locations that are their own item. */
  installed?: string;
  /** Tree digest of the last version recorded, kept for locations that are their own item. */
  digest?: string;
}

export async function readJson<T>(repo: IndexRepository, key: string): Promise<{ value: T | undefined; etag?: string }> {
  const state = await repo.getCrawlState(key);
  if (!state?.cursor) return { value: undefined, ...(state?.etag ? { etag: state.etag } : {}) };
  let value: T | undefined;
  try {
    value = JSON.parse(state.cursor) as T;
  } catch {
    value = undefined;
  }
  return { value, ...(state.etag ? { etag: state.etag } : {}) };
}

export async function writeState(
  repo: IndexRepository,
  key: string,
  at: string,
  fields: { cursor?: string; etag?: string },
): Promise<void> {
  await repo.putCrawlState({
    key,
    updatedAt: at,
    ...(fields.cursor !== undefined ? { cursor: fields.cursor } : {}),
    ...(fields.etag !== undefined ? { etag: fields.etag } : {}),
  });
}

/** The crawl_state key that stops an item's picture being copied again (admin `hide-cover`). */
export const noCoverKey = (itemId: string) => `nocover:${itemId}`;
