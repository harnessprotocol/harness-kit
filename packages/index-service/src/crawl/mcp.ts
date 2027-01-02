import { fetchMcpRegistry, type McpFetchOptions, type McpServerRecord } from "../sources/mcp-registry.js";
import { malwareAdvisories, type PackageRef } from "../sources/osv.js";
import type { IndexRepository } from "../repository.js";
import type { Item } from "../types.js";
import { isValidItemId } from "../ids.js";
import { mcpInstall } from "../install.js";
import { mcpRule, REPO_GONE } from "./curation.js";
import { packageRef, PKG_CHANGED } from "./mcp-packages.js";
import { clamp, DESCRIPTION_MAX, NAME_MAX } from "./items.js";
import { markMissing, revivedStatus } from "./ops.js";
import { readJson, writeState } from "./state.js";

export const MCP_SOURCE = "mcp-registry";
/** Most registry pages read in one run (100 entries each), both parts together. */
export const MAX_MCP_PAGES = 1500;
/** A full walk, deleted entries included, at least this often. Between them, only changed entries are read. */
export const MCP_FULL_WALK_MS = 7 * 86_400_000;
/**
 * How far before the last incremental walk's start the next one reaches: more than the 6 hours between
 * runs, so a changed entry is read again after the run that first saw it has checked its repo.
 */
export const MCP_SINCE_OVERLAP_MS = 7 * 3600_000;
const IDS_KEY = "mcp:ids";
/** The reason an entry whose package OSV lists as malware is unlisted with. Never revives. */
export const MALWARE = "malware";
const WALK_KEY = "mcp:walk";
const FULL_SEEN_KEY = "mcp:full-seen";

export interface McpRunResult {
  stoppedByDeadline: boolean;
  /** Registry entries read this run, and where the full walk stands. */
  mcp: McpReport;
}

export interface McpReport {
  entries: number;
  /** True when the full walk finished this run; false when it is in progress; absent when none ran. */
  fullDone?: boolean;
}

/**
 * How an entry stands with the listing bar: null listed; a reason unlisted; undefined when its
 * repo has not been checked yet. An entry with no GitHub repo is listed: the bar has nothing to
 * measure, and vendors' hosted servers rarely name one (IQ-9). One with a repo is listed while
 * the repo meets the bar, judged by the crawl's batched check.
 */
/**
 * Whether the registry entry offers anything to install: a remote or a package of any kind. Not
 * whether harness-kit can install it for you (templated URLs, cargo, OCI and mcpb packages are
 * usable by hand), so the NO_INSTALL rule hides only entries that offer nothing.
 */
const offersInstall = (s: McpServerRecord): boolean =>
  (Array.isArray(s.remotes) && s.remotes.length > 0) || (Array.isArray(s.packages) && s.packages.length > 0);

async function barReason(repo: IndexRepository, s: McpServerRecord, installable: boolean): Promise<string | null | undefined> {
  // A person's rule first (src/crawl/curation.ts): a vendor's own server is listed, an entry a rule hides is not.
  const rule = mcpRule({
    name: s.name,
    ...(s.repo ? { repo: s.repo } : {}),
    installable,
    description: s.description,
    remotes: (Array.isArray(s.remotes) ? s.remotes : []).map((r) => String((r as { url?: unknown } | null)?.url ?? "")),
    packaged: Array.isArray(s.packages) && s.packages.length > 0,
  });
  if (rule === "show") return null;
  if (rule !== undefined) return rule;
  if (!s.repo) return null;
  const c = await repo.getCandidate(s.repo);
  if (c?.gone) return REPO_GONE;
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

/** Where the walk stands between runs (`mcp:walk`). */
interface WalkState {
  /** updated_since for the next incremental walk: the start of the last one that finished. */
  nextSince?: string;
  /** An incremental walk cut short, resumed next run with the same updated_since. */
  inc?: { since: string; startedAt: string; cursor?: string };
  /** When the last full walk finished. */
  lastFullAt?: string;
  /** The full walk in progress, resumed by the next run. */
  full?: { startedAt: string; cursor?: string; clean: boolean };
}

type Opts = Parameters<typeof crawlMcp>[0];

/**
 * Reads the MCP Registry in two parts, each run. Uses no GitHub budget.
 *
 * 1. Entries changed since the last finished incremental walk (`updated_since`, which brings
 *    deleted entries too). Small, so new and changed servers arrive within a run.
 * 2. A full walk, deleted entries included, every MCP_FULL_WALK_MS. It resumes from its cursor
 *    across runs, so a registry larger than one run's share is still read to the end.
 *
 * An entry the registry marks deleted is unlisted as missing; it is not blocked, since most are
 * renames and retirements. An entry whose npm or PyPI package OSV lists as malware is blocked
 * (SR-20). Entries that drop out are marked missing only after a full walk that finished with
 * no skipped entries, so a partial or malformed listing never hides servers. Each entry's GitHub
 * repo is stored as a candidate the batched check watches, so the entry follows the bar.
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
  const state = (await readJson<WalkState>(repo, WALK_KEY)).value ?? {};
  const seen = new Set<string>();
  let pagesLeft = MAX_MCP_PAGES;
  let stoppedByDeadline = false;

  /** Reads pages until the end, the deadline, an error or the page limit. `looped`: the registry repeated a cursor. */
  const walk = async (fetchOpts: McpFetchOptions, cursor: string | undefined): Promise<{ done: boolean; cursor?: string; clean: boolean; looped?: true }> => {
    const cursors = new Set<string>();
    let clean = true;
    while (pagesLeft > 0) {
      if (opts.deadlineHit()) {
        stoppedByDeadline = true;
        return { done: false, ...(cursor ? { cursor } : {}), clean };
      }
      pagesLeft--;
      let page;
      try {
        page = await fetchMcpRegistry(opts.fetch, cursor, opts.signal, undefined, fetchOpts);
      } catch {
        opts.count("mcp:error");
        return { done: false, ...(cursor ? { cursor } : {}), clean };
      }
      if (page.skipped > 0) {
        clean = false;
        opts.count("mcp:invalid", page.skipped);
      }
      const fresh = page.servers.filter((s) => !seen.has(s.id));
      const malware = await advisories(opts, fresh);
      // An advisory check that failed stops here, so the page is read and checked again next run.
      if (malware === null) return { done: false, ...(cursor ? { cursor } : {}), clean };
      for (const s of fresh) {
        // Stopping mid-page keeps the page's cursor: the next run reads it again, and storing an entry twice changes nothing.
        if (opts.deadlineHit()) {
          stoppedByDeadline = true;
          return { done: false, ...(cursor ? { cursor } : {}), clean };
        }
        seen.add(s.id);
        await storeEntry(opts, s, malware.get(s.id));
      }
      const repos = fresh.flatMap((s) => (s.repo && s.status !== "deleted" ? [s.repo] : []));
      if (repos.length > 0) await repo.addCandidates(repos, "mcp", at);
      if (!page.next) return { done: true, clean };
      if (cursors.has(page.next)) {
        // A cursor that repeats would loop forever: give up this walk; the next one starts over.
        opts.count("mcp:loop");
        return { done: true, clean: false, looped: true };
      }
      cursors.add(page.next);
      cursor = page.next;
    }
    return { done: false, ...(cursor ? { cursor } : {}), clean };
  };

  const next: WalkState = { ...state };
  // 1. What changed since the last incremental walk. The first run has none to go from: the full walk it starts covers it.
  if (state.nextSince) {
    // A walk cut short resumes at its cursor with the same updated_since, so a large backlog still gets through.
    const inc = state.inc ?? { since: new Date(Date.parse(state.nextSince) - MCP_SINCE_OVERLAP_MS).toISOString(), startedAt: at };
    const r = await walk({ updatedSince: inc.since }, inc.cursor);
    if (r.done) {
      delete next.inc;
      // One the registry looped leaves nextSince where it was, so nothing is skipped.
      if (!r.looped) next.nextSince = inc.startedAt;
    } else {
      next.inc = { since: inc.since, startedAt: inc.startedAt, ...(r.cursor ? { cursor: r.cursor } : {}) };
    }
  } else {
    next.nextSince = at;
  }

  // 2. The full walk: resumed, or started when due.
  const due = !state.lastFullAt || Date.parse(at) - Date.parse(state.lastFullAt) >= MCP_FULL_WALK_MS;
  let ids: string[];
  let fullDone: boolean | undefined;
  // A full walk older than two cycles (a cursor the registry keeps refusing) starts over.
  const stale = state.full !== undefined && Date.parse(at) - Date.parse(state.full.startedAt) >= 2 * MCP_FULL_WALK_MS;
  if (stale) opts.count("mcp:restart");
  if (state.full || due) {
    const resumed = state.full && !stale ? state.full : undefined;
    const full = resumed ?? { startedAt: at, clean: true };
    // Every entry seen since the full walk started counts as present, whichever part saw it.
    const present = new Set(resumed ? ((await readJson<string[]>(repo, FULL_SEEN_KEY)).value ?? []) : []);
    const r = await walk({ includeDeleted: true }, full.cursor);
    for (const id of seen) present.add(id);
    const clean = full.clean && r.clean;
    fullDone = r.done;
    if (r.done) {
      if (clean) {
        for (const id of prev) if (!present.has(id)) await markMissing(repo, id, at);
        ids = [...present];
      } else {
        ids = [...new Set([...prev, ...present])];
      }
      delete next.full;
      next.lastFullAt = at;
      // mcp:full-seen is left as it is: a new walk never reads it, and clearing it before mcp:walk is written could lose it.
    } else {
      next.full = { startedAt: full.startedAt, ...(r.cursor ? { cursor: r.cursor } : {}), clean };
      await writeState(repo, FULL_SEEN_KEY, at, { cursor: JSON.stringify([...present]) });
      ids = [...new Set([...prev, ...seen])];
    }
  } else {
    ids = [...new Set([...prev, ...seen])];
  }

  await writeState(repo, IDS_KEY, at, { cursor: JSON.stringify(ids) });
  await writeState(repo, WALK_KEY, at, { cursor: JSON.stringify(next) });
  return { stoppedByDeadline, mcp: { entries: seen.size, ...(fullDone !== undefined ? { fullDone } : {}) } };
}

/**
 * Malware advisories for a page's npm and PyPI packages, by item id; null when OSV failed. Only a
 * package at a named version is checked: an advisory on one hijacked release must not block the server for good.
 */
async function advisories(opts: Opts, servers: McpServerRecord[]): Promise<Map<string, string> | null> {
  const refs: Array<{ id: string; pkg: PackageRef }> = [];
  for (const s of servers) {
    if (s.status === "deleted" || !isValidItemId(s.id)) continue;
    const install = mcpInstall(s.remotes, s.packages);
    for (const p of install?.packages ?? []) if (p.version) refs.push({ id: s.id, pkg: { registryType: p.registryType, identifier: p.identifier, ...(p.version ? { version: p.version } : {}) } });
  }
  const out = new Map<string, string>();
  if (refs.length === 0) return out;
  let hits: string[][];
  try {
    hits = await malwareAdvisories(opts.fetch, refs.map((r) => r.pkg), opts.signal);
  } catch {
    opts.count("osv:error");
    return null;
  }
  refs.forEach((r, i) => {
    const ids = hits[i] ?? [];
    if (ids.length === 0 || out.has(r.id)) return;
    const where = r.pkg.registryType === "npm" ? "npm" : "PyPI";
    out.set(r.id, `Package ${r.pkg.identifier}${r.pkg.version ? ` ${r.pkg.version}` : ""} (${where}) is listed as malware by OSV: ${ids.slice(0, 3).join(", ")}`);
  });
  return out;
}

/** Its own try: a database without migration 021 yet must not stop a malware block. */
async function storeOffers(opts: Opts, s: McpServerRecord): Promise<void> {
  try {
    await opts.repo.putMcpOffers(s.id, {
      remotes: Array.isArray(s.remotes) ? s.remotes.length : 0,
      packages: Array.isArray(s.packages) ? s.packages.length : 0,
    });
  } catch {
    opts.count("offers:error");
  }
}

/** Stores one registry entry. Errors are counted, not thrown: one bad entry must not stop the rest. */
async function storeEntry(opts: Opts, s: McpServerRecord, malware: string | undefined): Promise<void> {
  const { repo, at } = opts;
  if (!isValidItemId(s.id)) {
    // An id the API and admin CLI cannot address is never stored.
    opts.count("unsupported-id");
    return;
  }
  try {
    if (s.status === "deleted") {
      // Removed from the registry: unlisted, never blocked (most are renames). An entry never stored stays unstored.
      if (await markMissing(repo, s.id, at)) opts.count("mcp:deleted");
      return;
    }
    const existing = await repo.getItem(s.id);
    // As on the GitHub path: a marker between the row and its new-item event, so a failed
    // event write is retried next run instead of lost behind the now-existing row.
    const pendingKey = `pending-new:${s.id}`;
    const isNew = !existing || (await repo.getCrawlState(pendingKey))?.cursor === "1";
    if (!existing) await writeState(repo, pendingKey, at, { cursor: "1" });
    const install = mcpInstall(s.remotes, s.packages);
    // Malware keeps the entry unlisted for good: MALWARE is not a reason that revives.
    const status = malware !== undefined ? { status: "delisted" as const, delistReason: MALWARE } : statusFor(existing, await barReason(repo, s, offersInstall(s)), opts.judged === true);
    const item: Item = {
      id: s.id,
      kind: "mcp-server",
      name: clamp(s.name, NAME_MAX),
      description: clamp(s.description.trim(), DESCRIPTION_MAX),
      ...(s.repo ? { repo: s.repo } : {}),
      sources: existing ? (existing.sources.includes(MCP_SOURCE) ? existing.sources : [...existing.sources, MCP_SOURCE]) : [MCP_SOURCE],
      firstSeen: existing?.firstSeen ?? at,
      // Of the same repo, until the crawl's copyRepoFacts reads them again.
      ...(s.repo && existing?.repo === s.repo ? { ...(existing.stars !== undefined ? { stars: existing.stars } : {}), ...(existing.lastActivity ? { lastActivity: existing.lastActivity } : {}) } : {}),
      ...status,
      ...(install ? { install } : {}),
      // A scan of another package version is not this one's: hidden until the new one is read.
      ...(existing && packageRef(existing.install) !== packageRef(install) ? { lastSkip: { reason: PKG_CHANGED, at } } : existing?.lastSkip ? { lastSkip: existing.lastSkip } : {}),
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
    await storeOffers(opts, s);
    if (malware !== undefined && !(await repo.hasBlock(s.id))) {
      // Event first, as in delist(): a crash between the two repeats the event instead of losing it.
      await repo.appendEvent({ at, type: "blocked", itemId: s.id, reason: malware });
      if (await repo.addBlock({ itemId: s.id, reason: malware, at })) opts.count("upstream:blocked");
    }
  } catch {
    opts.count("error:db");
  }
}
