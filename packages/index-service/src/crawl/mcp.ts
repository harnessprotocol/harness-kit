import { fetchMcpRegistry, type McpServerRecord } from "../sources/mcp-registry.js";
import type { IndexRepository } from "../repository.js";
import type { Item } from "../types.js";
import { isValidItemId } from "../ids.js";
import { mcpInstall } from "../install.js";
import { clamp, DESCRIPTION_MAX, NAME_MAX } from "./items.js";
import { markMissing, revivedStatus } from "./ops.js";
import { readJson, writeState } from "./state.js";

export const MCP_SOURCE = "mcp-registry";
export const MAX_MCP_PAGES = 500;
const IDS_KEY = "mcp:ids";

export interface McpRunResult {
  stoppedByDeadline: boolean;
}

/**
 * Walks the MCP Registry from the start. Uses no GitHub budget. Entries that drop
 * out are marked missing only after a walk that finished with no skipped entries,
 * so a partial or malformed listing never hides servers.
 */
export async function crawlMcp(opts: {
  repo: IndexRepository;
  fetch: typeof fetch;
  at: string;
  signal?: AbortSignal;
  deadlineHit: () => boolean;
  count: (key: string, n?: number) => void;
}): Promise<McpRunResult> {
  const { repo, at } = opts;
  const prev = (await readJson<string[]>(repo, IDS_KEY)).value ?? [];
  const seen = new Map<string, McpServerRecord>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let complete = false;
  let clean = true;
  let stoppedByDeadline = false;

  for (let pages = 0; pages < MAX_MCP_PAGES; pages++) {
    if (opts.deadlineHit()) {
      stoppedByDeadline = true;
      break;
    }
    let page;
    try {
      page = await fetchMcpRegistry(opts.fetch, cursor, opts.signal);
    } catch {
      opts.count("mcp:error");
      break;
    }
    if (page.skipped > 0) {
      clean = false;
      opts.count("mcp:invalid", page.skipped);
    }
    for (const s of page.servers) if (!seen.has(s.id)) seen.set(s.id, s);
    if (!page.next) {
      complete = true;
      break;
    }
    if (cursors.has(page.next)) break;
    cursors.add(page.next);
    cursor = page.next;
  }

  for (const s of seen.values()) {
    if (!isValidItemId(s.id)) {
      // An id the API and admin CLI cannot address is never stored.
      opts.count("unsupported-id");
      continue;
    }
    try {
      const existing = await repo.getItem(s.id);
      // As on the GitHub path: a marker between the row and its new-item event, so a failed
      // event write is retried next run instead of lost behind the now-existing row.
      const pendingKey = `pending-new:${s.id}`;
      const isNew = !existing || (await repo.getCrawlState(pendingKey))?.cursor === "1";
      if (!existing) await writeState(repo, pendingKey, at, { cursor: "1" });
      const install = mcpInstall(s.remotes, s.packages);
      const item: Item = {
        id: s.id,
        kind: "mcp-server",
        name: clamp(s.name, NAME_MAX),
        description: clamp(s.description.trim(), DESCRIPTION_MAX),
        ...(s.repo ? { repo: s.repo } : {}),
        sources: existing ? (existing.sources.includes(MCP_SOURCE) ? existing.sources : [...existing.sources, MCP_SOURCE]) : [MCP_SOURCE],
        firstSeen: existing?.firstSeen ?? at,
        ...revivedStatus(existing),
        ...(install ? { install } : {}),
      };
      await repo.upsertItem(item);
      if (isNew) {
        await repo.appendEvent({ at, type: "new-item", itemId: s.id });
        await writeState(repo, pendingKey, at, {});
      }
    } catch {
      // One bad entry must not stop the rest; it is retried next run.
      opts.count("error:db");
    }
  }

  const finished = complete && clean;
  if (finished) {
    for (const id of prev) if (!seen.has(id)) await markMissing(repo, id, at);
  }
  const ids = finished ? [...seen.keys()] : [...new Set([...prev, ...seen.keys()])];
  await writeState(repo, IDS_KEY, at, { cursor: JSON.stringify(ids) });
  return { stoppedByDeadline };
}
