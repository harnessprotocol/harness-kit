import type { IndexRepository } from "../repository.js";
import type { Item, ItemStatus } from "../types.js";

export const NOINDEX = "noindex";

/** Missing items, and items the author delisted with `.harness-noindex`, come back when found again. Other delistings stand. */
export function revivedStatus(existing: Item | null): Pick<Item, "status" | "delistReason"> {
  if (!existing || existing.status === "missing") return { status: "active" };
  if (existing.status === "delisted" && existing.delistReason !== NOINDEX) {
    return { status: "delisted", ...(existing.delistReason !== undefined ? { delistReason: existing.delistReason } : {}) };
  }
  return { status: "active" };
}

function withStatus(item: Item, status: ItemStatus, delistReason?: string): Item {
  const { delistReason: _, ...rest } = item;
  return { ...rest, status, ...(delistReason !== undefined ? { delistReason } : {}) };
}

/** Active → missing, with one event. Already missing or delisted items are left alone. Returns true on a change. */
export async function markMissing(repo: IndexRepository, id: string, at: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || item.status !== "active") return false;
  await repo.upsertItem(withStatus(item, "missing"));
  await repo.appendEvent({ at, type: "missing", itemId: id });
  return true;
}

/** Returns true when the item was active and is now delisted. */
export async function delist(repo: IndexRepository, id: string, reason: string, at: string): Promise<boolean> {
  const item = await repo.getItem(id);
  if (!item || item.status === "delisted") return false;
  const wasActive = item.status === "active";
  await repo.upsertItem(withStatus(item, "delisted", reason));
  await repo.appendEvent({ at, type: "delisted", itemId: id, reason });
  return wasActive;
}

export async function addSource(repo: IndexRepository, id: string, source: string): Promise<void> {
  const item = await repo.getItem(id);
  if (!item || item.sources.includes(source)) return;
  await repo.upsertItem({ ...item, sources: [...item.sources, source] });
}

export async function removeSource(repo: IndexRepository, id: string, source: string): Promise<void> {
  const item = await repo.getItem(id);
  if (!item || !item.sources.includes(source)) return;
  await repo.upsertItem({ ...item, sources: item.sources.filter((s) => s !== source) });
}
