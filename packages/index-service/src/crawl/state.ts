import type { IndexRepository } from "../repository.js";

/**
 * Crawl bookkeeping lives in `crawl_state` rows. Keys:
 * - `repo:<owner/repo lowercased>`: etag of the last processed head, cursor = JSON RepoState
 * - `repos:discovered`: cursor = JSON array of repos found by references and code search
 * - `crawl:position`: cursor = lowercased repo the last run stopped at
 * - `search:<query>`: cursor = next code-search page (1-10)
 * - `digest:<digest>`: cursor = id of the item that first held this tree (dedupe)
 * - `mcp:ids`: cursor = JSON array of MCP item ids seen
 * - `referrers:<owner/repo lowercased>`: cursor = JSON array of marketplace repos listing it
 * - `pending-new:<item id>`: cursor "1" between writing a new item and its new-item event
 */
export interface RepoState {
  /** Spelling used in item ids; the first one seen wins. */
  name: string;
  /** Item locations in this repo, by their own id. */
  locations: Record<string, Location>;
}

export interface Location {
  /** The item this location is stored under: itself, or the item whose tree it duplicates. */
  item: string;
  /** Last good installed digest, kept for locations that are their own item. */
  installed?: string;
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
