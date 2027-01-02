// Picks the index items that get a static page.
import { itemPath } from '../lib/index-api/popular-path.ts';

/**
 * The most starred item of each repository. A repository's stars say nothing about which of its
 * items matters, so the index's own order within the repository decides. Leaves out items that
 * are blocked or that the scan flagged as critical, which the site should not put forward, and
 * items with no description, which are no use in a search result.
 */
export function pickPopular(items, blockedIds, limit) {
  const byRepo = new Map();
  for (const item of items) {
    if (!item.repo || !item.description?.trim() || !itemPath(item.id)) continue;
    if (blockedIds.has(item.id) || item.scanStatus === 'critical') continue;
    const key = item.repo.toLowerCase();
    if (!byRepo.has(key)) byRepo.set(key, item);
  }
  return [...byRepo.values()].sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0)).slice(0, limit);
}
