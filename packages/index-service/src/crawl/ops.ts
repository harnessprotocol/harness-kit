import type { IndexRepository } from "../repository.js";
import { REPO_RE } from "../sources/common.js";
import type { Item, ItemStatus } from "../types.js";
import { QUALITY_REASONS } from "./bar.js";
import { readJson, writeState, type RepoState } from "./state.js";

export const NOINDEX = "noindex";
/** Delist reason for the items of a repo whose name now belongs to a different GitHub repo. */
export const REPO_REPLACED = "repo-replaced";
/** Most sources stored on one item. Copies past it are not recorded (`cap:sources`). */
export const MAX_SOURCES = 100;

/** Delistings that end when the item is found listable again: the author's opt-out and the listing bar's. */
export function revives(reason: string | undefined): boolean {
  return reason === NOINDEX || (reason !== undefined && QUALITY_REASONS.includes(reason));
}

/**
 * Missing items, items the author delisted with `.harness-noindex`, and items the listing bar
 * unlisted come back when found again (the crawl walks a repo only while it meets the bar). Other
 * delistings stand, REPO_REPLACED among them: an admin decides whether the new repo's item is listed.
 */
export function revivedStatus(existing: Item | null): Pick<Item, "status" | "delistReason"> {
  if (!existing || existing.status === "missing") return { status: "active" };
  if (existing.status === "delisted" && !revives(existing.delistReason)) {
    return { status: "delisted", ...(existing.delistReason !== undefined ? { delistReason: existing.delistReason } : {}) };
  }
  return { status: "active" };
}

function withStatus(item: Item, status: ItemStatus, delistReason?: string): Item {
  const { delistReason: _, ...rest } = item;
  return { ...rest, status, ...(delistReason !== undefined ? { delistReason } : {}) };
}

/** Active → missing, with an event. Already missing or delisted items are left alone. Returns true on a change. */
export async function markMissing(repo: IndexRepository, id: string, at: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || item.status !== "active") return false;
  // Event first, for the reason given in delist.
  await repo.appendEvent({ at, type: "missing", itemId: id });
  await repo.upsertItem(withStatus(item, "missing"));
  return true;
}

/** Returns true when the item was active and is now delisted. */
export async function delist(repo: IndexRepository, id: string, reason: string, at: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || item.status === "delisted") return false;
  const wasActive = item.status === "active";
  // Event first. Events are at-least-once: a crash between the two writes leaves an extra
  // event, and a re-run (item still not delisted) completes the change. The other order
  // would lose the event, since the re-run would see a delisted item and do nothing.
  await repo.appendEvent({ at, type: "delisted", itemId: id, reason });
  await repo.upsertItem(withStatus(item, "delisted", reason));
  return wasActive;
}

/**
 * The repo under this item's name is a different GitHub repo now: the old item must not come back
 * under its id with the new owner's content. Delists it with REPO_REPLACED, also when the author
 * had delisted it with `.harness-noindex` (that reason revives). Any other delisting stands.
 * Returns true when the item was active.
 */
export async function delistReplaced(repo: IndexRepository, id: string, at: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || (item.status === "delisted" && item.delistReason !== NOINDEX)) return false;
  const wasActive = item.status === "active";
  // Event first, for the reason given in delist.
  await repo.appendEvent({ at, type: "delisted", itemId: id, reason: REPO_REPLACED });
  await repo.upsertItem(withStatus(item, "delisted", REPO_REPLACED));
  return wasActive;
}

/** Returns false when the item already holds MAX_SOURCES sources and `source` was not added. */
export async function addSource(repo: IndexRepository, id: string, source: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || item.sources.includes(source)) return true;
  if (item.sources.length >= MAX_SOURCES) return false;
  await repo.upsertItem({ ...item, sources: [...item.sources, source] });
  return true;
}

export async function removeSource(repo: IndexRepository, id: string, source: string): Promise<void> {
  const item = await repo.getItem(id);
  if (!item || !item.sources.includes(source)) return;
  await repo.upsertItem({ ...item, sources: item.sources.filter((s) => s !== source) });
}

/** `gh:<owner>/<repo>[/<path>]` → `<owner>/<repo>`; other sources → undefined. */
export function repoOfLocation(source: string): string | undefined {
  if (!source.startsWith("gh:")) return undefined;
  const parts = source.slice(3).split("/");
  const repo = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : "";
  return REPO_RE.test(repo) ? repo : undefined;
}

/** Forgets the stored etag of a repo, so the next crawl re-processes it. */
export async function clearEtag(repo: IndexRepository, repoName: string, at: string): Promise<void> {
  const key = `repo:${repoName.toLowerCase()}`;
  const state = await repo.getCrawlState(key);
  if (!state?.etag) return;
  await writeState(repo, key, at, state.cursor !== undefined ? { cursor: state.cursor } : {});
}

/**
 * A primary left active, or no longer holds the tree its copies share: the other repos
 * stored as sources on it must be judged on their own again. Clearing their etags makes
 * the next run re-process them, and recordItem then makes each its own item.
 * Returns the repos whose etags were cleared, lowercased.
 */
export async function releaseCopies(repo: IndexRepository, id: string, at: string): Promise<Set<string>> {
  const released = new Set<string>();
  const item = await repo.getItem(id);
  if (!item) return released;
  for (const source of item.sources) {
    if (source === id) continue;
    const repoName = repoOfLocation(source);
    if (repoName && !released.has(repoName.toLowerCase())) {
      released.add(repoName.toLowerCase());
      await clearEtag(repo, repoName, at);
    }
  }
  return released;
}

/**
 * Unlists the listed items of a repo for a listing-bar reason, releases their copies, and clears
 * the repo's etag so the walk reads it again once it meets the bar. Items already delisted (opt-out,
 * operator) or missing are left alone. Returns how many were unlisted.
 */
export async function unlistRepo(repo: IndexRepository, repoName: string, reason: string, at: string): Promise<number> {
  const { value } = await readJson<RepoState>(repo, `repo:${repoName.toLowerCase()}`);
  let n = 0;
  for (const [loc, l] of Object.entries(value?.locations ?? {})) {
    if (l.item !== loc) continue;
    if ((await repo.getItem(loc))?.status !== "active") continue;
    if (await delist(repo, loc, reason, at)) {
      n++;
      await releaseCopies(repo, loc, at);
    }
  }
  await clearEtag(repo, repoName, at);
  return n;
}
