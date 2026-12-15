import { fetchMcpRegistry, type McpServerRecord } from "../sources/mcp-registry.js";
import type { IndexRepository } from "../repository.js";
import type { Item } from "../types.js";
import { isValidItemId } from "../ids.js";
import { mcpInstall } from "../install.js";
import { mcpRule } from "./curation.js";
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
 * How an entry stands with the listing bar: null listed; a reason unlisted; undefined when its
 * repo has not been checked yet. An entry with no GitHub repo is listed: the bar has nothing to
 * measure, and vendors' hosted servers rarely name one (IQ-9). One with a repo is listed while
 * the repo meets the bar, judged by the crawl's batched check.
 */
async function barReason(repo: IndexRepository, s: McpServerRecord, installable: boolean): Promise<string | null | undefined> {
  // A person's rule first (src/crawl/curation.ts): a vendor's own server is listed, an entry a rule hides is not.
  const rule = mcpRule({ name: s.name, ...(s.repo ? { repo: s.repo } : {}), installable });
  if (rule === "show") return null;
  if (rule !== undefined) return rule;
  if (!s.repo) return null;
  const c = await repo.getCandidate(s.repo);
  if (!c?.checked) return undefined;
  return c.watch ?? null;
}

/** The status an entry gets. Before the one-time judgement (`judged`), an entry listed now stays listed. */
function statusFor(existing: Item | null, reason: string | null | undefined, judged: boolean): Pick<Item, "status" | "delistReason"> {
  const base = revivedStatus(existing);
  if (reason === undefined) {
    // Not checked yet: a new entry waits unlisted; a known one keeps what it has.
    if (!existing) return { status: "delisted", delistReason: "below-bar" };
    return existing.status === "delisted" ? { status: "delisted", ...(existing.delistReason !== undefined ? { delistReason: existing.delistReason } : {}) } : base;
  }
  if (reason === null || base.status !== "active") return base;
  if (existing?.status === "active" && !judged) return base;
  return { status: "delisted", delistReason: reason };
}

/**
 * Walks the MCP Registry from the start. Uses no GitHub budget. Entries that drop
 * out are marked missing only after a walk that finished with no skipped entries,
 * so a partial or malformed listing never hides servers. Each entry's GitHub repo is
 * stored as a candidate the batched check watches, so the entry follows the bar.
 */
export async function crawlMcp(opts: {
  repo: IndexRepository;
  fetch: typeof fetch;
  at: string;
  signal?: AbortSignal;
  deadlineHit: () => boolean;
  count: (key: string, n?: number) => void;
  /** The one-time judgement has run: listed entries may be unlisted. */
  judged?: boolean;
  /** Called for each entry unlisted, with the reason. */
  unlisted?: (reason: string) => void;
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
    if (opts.deadlineHit()) {
      // A stopped run leaves the rest for the next one and marks nothing missing.
      stoppedByDeadline = true;
      break;
    }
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
      const status = statusFor(existing, await barReason(repo, s, install !== undefined), opts.judged === true);
      const item: Item = {
        id: s.id,
        kind: "mcp-server",
        name: clamp(s.name, NAME_MAX),
        description: clamp(s.description.trim(), DESCRIPTION_MAX),
        ...(s.repo ? { repo: s.repo } : {}),
        sources: existing ? (existing.sources.includes(MCP_SOURCE) ? existing.sources : [...existing.sources, MCP_SOURCE]) : [MCP_SOURCE],
        firstSeen: existing?.firstSeen ?? at,
        ...status,
        ...(install ? { install } : {}),
      };
      if (existing?.status === "active" && status.status === "delisted") {
        // Event first, as in delist().
        await repo.appendEvent({ at, type: "delisted", itemId: s.id, reason: status.delistReason! });
        opts.unlisted?.(status.delistReason!);
      }
      await repo.upsertItem(item);
      // An entry stored unlisted keeps its pending-new marker: its new-item event comes when it is first listed.
      if (isNew && status.status === "active") {
        await repo.appendEvent({ at, type: "new-item", itemId: s.id });
        await writeState(repo, pendingKey, at, {});
      }
    } catch {
      // One bad entry must not stop the rest; it is retried next run.
      opts.count("error:db");
    }
  }

  const repos = [...seen.values()].flatMap((s) => (s.repo ? [s.repo] : []));
  if (repos.length > 0) await repo.addCandidates(repos, "mcp", at);

  const finished = complete && clean && !stoppedByDeadline;
  if (finished) {
    for (const id of prev) if (!seen.has(id)) await markMissing(repo, id, at);
  }
  const ids = finished ? [...seen.keys()] : [...new Set([...prev, ...seen.keys()])];
  await writeState(repo, IDS_KEY, at, { cursor: JSON.stringify(ids) });
  return { stoppedByDeadline };
}
