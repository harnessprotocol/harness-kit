// Read-only public API. Plain node:http, no framework, no write path: it runs as the
// index_reader database role and never signs anything. Query strings and item ids are never
// logged (they can hold user search text); the log line is method, route pattern and status.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { IndexRepository } from "./repository.js";
import { type ItemKind, type SearchQuery, type SearchSort, type ContentFilter, CONTENT_FILTERS } from "./types.js";
import { TOPIC_TAGS } from "./topics.js";
import { readInstall } from "./install.js";
import { isValidItemId, MAX_ID_LENGTH } from "./ids.js";
import { currentView, factsView, scanView, skipView, summarize } from "./http/views.js";
import type { ItemSummary } from "./http/views.js";
import { Busy, SharedReads } from "./http/shared-reads.js";

const MAX_ALIASES = 50;
export const FIRST_PARTY_PREFIX = "gh:harnessprotocol/harness-kit";

const KINDS: readonly string[] = ["plugin", "skill", "workflow", "mcp-server"];
const SORTS: readonly string[] = ["popular", "new", "recent"];
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_Q = 200;
const MAX_OFFSET = 10_000;
/** From here on a page waits in the deep lane. The site's own pager rarely gets this far. */
const DEEP_OFFSET = 1_000;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 24;
const MAX_VERSIONS = 100;

export interface IndexLogEntry {
  method: string;
  route: string;
  status: number;
  /** On an unexpected failure: the error's class name, never its message. */
  errorClass?: string;
  /** On an unexpected failure: the error's string `code`, when it has a plain one. */
  errorCode?: string;
}

export interface IndexHttpOptions {
  repo: IndexRepository;
  /** The signing key id whose envelopes are served. Never empty. */
  keyId: string;
  log?: (entry: IndexLogEntry) => void;
  /** Test seam: the clock shared answers age by. */
  now?: () => number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

type CacheSeconds = number | "no-store";
interface Result {
  status: number;
  body: unknown;
  cache: CacheSeconds;
}

const ok = (body: unknown, cache: CacheSeconds): Result => ({ status: 200, body, cache });

function intParam(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const all = params.getAll(name);
  if (all.length > 1) throw new HttpError(400, `invalid-${name}`);
  if (all.length === 0 || all[0] === "") return fallback;
  if (!/^-?\d{1,15}$/.test(all[0]!)) throw new HttpError(400, `invalid-${name}`);
  return Math.min(max, Math.max(min, Number(all[0])));
}

function textParam(params: URLSearchParams, name: string, max: number): string | undefined {
  const all = params.getAll(name);
  if (all.length > 1) throw new HttpError(400, `invalid-${name}`);
  const value = all[0];
  if (value === undefined || value === "") return undefined;
  if (value.length > max || value.includes("\u0000")) throw new HttpError(400, `invalid-${name}`);
  return value;
}

/** Decodes one path segment, once. */
function decodeId(segment: string): string {
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid-id");
  }
  if (!isValidItemId(id)) throw new HttpError(400, "invalid-id");
  return id;
}

/** Class name and plain string code only. The message can carry a connection string, so it is never read. */
function describeFailure(error: unknown): { errorClass?: string; errorCode?: string } {
  const plain = (value: unknown): string | undefined =>
    typeof value === "string" && /^[A-Za-z0-9_.$-]{1,64}$/.test(value) ? value : undefined;
  const errorClass = plain((error as { constructor?: { name?: unknown } } | null)?.constructor?.name);
  const errorCode = plain((error as { code?: unknown } | null)?.code);
  return { ...(errorClass ? { errorClass } : {}), ...(errorCode ? { errorCode } : {}) };
}

export function createIndexHttpHandler(options: IndexHttpOptions) {
  const { repo, keyId } = options;
  if (!keyId) throw new Error("keyId is required");

  const reads = new SharedReads(options.now);

  const visible = (item: { id: string; status: string }, firstPartyOnly: boolean): boolean =>
    item.status === "active" &&
    (!firstPartyOnly || item.id === FIRST_PARTY_PREFIX || item.id.startsWith(`${FIRST_PARTY_PREFIX}/`));

  async function search(params: URLSearchParams, forcedKind?: ItemKind): Promise<Result> {
    const kindParam = textParam(params, "kind", 50);
    if (kindParam !== undefined && !KINDS.includes(kindParam)) throw new HttpError(400, "invalid-kind");
    const kind = forcedKind ?? (kindParam as ItemKind | undefined);
    const tag = textParam(params, "tag", 50);
    if (tag !== undefined && !TOPIC_TAGS.has(tag)) throw new HttpError(400, "invalid-tag");
    const contains = textParam(params, "contains", 20);
    if (contains !== undefined && !(CONTENT_FILTERS as readonly string[]).includes(contains)) throw new HttpError(400, "invalid-contains");
    const sort = textParam(params, "sort", 20);
    if (sort !== undefined && !SORTS.includes(sort)) throw new HttpError(400, "invalid-sort");
    const q = textParam(params, "q", MAX_Q);
    const limit = intParam(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = intParam(params, "offset", 0, 0, MAX_OFFSET);
    const { firstPartyOnly } = await repo.getFlags();
    const query: SearchQuery = {
      ...(q !== undefined ? { q } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(tag !== undefined ? { tag } : {}),
      ...(contains !== undefined ? { contains: contains as ContentFilter } : {}),
      ...(sort !== undefined ? { sort: sort as SearchSort } : {}),
      ...(firstPartyOnly ? { idScope: FIRST_PARTY_PREFIX } : {}),
      limit,
      offset,
    };
    const { items, total } = await reads.get(offset >= DEEP_OFFSET ? "deep" : q !== undefined ? "search" : "page", JSON.stringify(["items", query]), () => repo.searchItems(query));
    // Which items a page holds is shared; the flag above, scans and blocks are read each time, so
    // they count at once and a label never describes another version than the kit record beside it.
    // Kit eligibility needs the current signed record, without a detail request per card. Older
    // clients retain the original response shape.
    const kit = params.get("kit") === "1";
    const [scans, versions] = await Promise.all([
      repo.currentScanSummaries(items.map((i) => i.id)),
      kit ? repo.kitVersions(items.filter((i) => i.kind === "skill").map((i) => i.id), keyId) : null,
    ]);
    const scanOf = new Map(scans.map((s) => [s.itemId, s]));
    return ok({
      items: items.map((i) => ({
        ...summarize(i, scanOf.get(i.id)),
        ...(versions?.has(i.id) ? { kit: versions.get(i.id) } : {}),
      })),
      total,
      ...(versions ? { kitMetadata: true } : {}),
    }, 300);
  }

  async function tags(params: URLSearchParams): Promise<Result> {
    const kindParam = textParam(params, "kind", 50);
    if (kindParam !== undefined && !KINDS.includes(kindParam)) throw new HttpError(400, "invalid-kind");
    const { firstPartyOnly } = await repo.getFlags();
    const counts = await reads.get("page", JSON.stringify(["tags", kindParam, firstPartyOnly]), () =>
      repo.tagCounts({
        ...(kindParam !== undefined ? { kind: kindParam as ItemKind } : {}),
        ...(firstPartyOnly ? { idScope: FIRST_PARTY_PREFIX } : {}),
      }),
    );
    return ok({ tags: counts.filter((c) => TOPIC_TAGS.has(c.tag)) }, 300);
  }

  async function contents(): Promise<Result> {
    const { firstPartyOnly } = await repo.getFlags();
    return ok(await reads.get("page", `contents ${firstPartyOnly}`, () => repo.contentCounts(firstPartyOnly ? { idScope: FIRST_PARTY_PREFIX } : {})), 300);
  }

  /** Per-kind totals and the index's last change, for a browser's tabs and its "updated" line. */
  async function stats(): Promise<Result> {
    const { firstPartyOnly } = await repo.getFlags();
    const [kinds, updatedAt] = await reads.get("page", `stats ${firstPartyOnly}`, () =>
      Promise.all([repo.kindCounts(firstPartyOnly ? { idScope: FIRST_PARTY_PREFIX } : {}), repo.lastEventAt()]),
    );
    const total = Object.values(kinds).reduce((sum, n) => sum + (n ?? 0), 0);
    return ok({ total, kinds, updatedAt }, 300);
  }

  async function listedItem(id: string) {
    const [item, flags] = await Promise.all([repo.getItem(id), repo.getFlags()]);
    if (!item || !visible(item, flags.firstPartyOnly)) throw new HttpError(404, "not-found");
    return item;
  }

  /** One blocklist read per request. An entry with no digest blocks every version of the item. */
  const blockedIn = (list: Array<{ itemId: string; digest?: string }>, id: string, digest: string): boolean =>
    list.some((b) => b.itemId === id && (b.digest === undefined || b.digest === digest));

  async function detail(id: string): Promise<Result> {
    const item = await listedItem(id);
    const digest = await repo.currentDigest(id);
    const version = digest === null ? null : await repo.getVersion(id, digest);
    const record = version ? await repo.getScan(id, version.digest) : null;
    const stored = version ? await repo.getSignature("version", `${id}|${version.digest}`, keyId) : null;
    const blocks = await repo.blocklist();
    // An item with no versions (an MCP server) is blocked only by an entry for every version.
    const blocked = version ? blockedIn(blocks, id, version.digest) : blocks.some((b) => b.itemId === id && b.digest === undefined);
    const { firstPartyOnly } = await repo.getFlags();
    const copies = await repo.copiesOf(id, firstPartyOnly ? FIRST_PARTY_PREFIX : undefined);
    const others = copies.filter((c) => c.id !== id);
    const summary: ItemSummary = summarize(item, record ? { label: record.label, status: String((record.report as { scan_status?: unknown })?.scan_status ?? "") } : undefined);
    return ok(
      {
        item: summary,
        current: version ? currentView(version) : null,
        // Other listings of the same installed files; `canonical` is the one search results show.
        // The stored mark spans the whole index; first-party-only mode may not show that item.
        canonical: firstPartyOnly ? (copies[0]?.id ?? id) : (item.copyOf ?? id),
        aliases: others.slice(0, MAX_ALIASES).map((c) => ({ id: c.id, ...(c.repo !== undefined ? { repo: c.repo } : {}), ...(c.stars !== undefined ? { stars: c.stars } : {}) })),
        ...(others.length > MAX_ALIASES ? { aliasesTotal: others.length } : {}),
        blocked,
        // A blocked item gets no install command.
        install: blocked ? null : (readInstall(item.install) ?? null),
        signed: stored !== null,
        latest: stored ? { record: stored.payload, signature: stored.signature, keyId: stored.keyId } : null,
        scan: version ? scanView(record) : null,
        skipped: version ? null : skipView(item),
        facts: version ? factsView(record) : null,
      },
      300,
    );
  }

  async function versions(id: string): Promise<Result> {
    await listedItem(id);
    const [list, current, blocks] = await Promise.all([repo.listVersions(id, MAX_VERSIONS), repo.currentDigest(id), repo.blocklist()]);
    return ok(
      { versions: list.map((v) => ({ ...currentView(v), indexedAt: v.indexedAt, current: v.digest === current, blocked: blockedIn(blocks, id, v.digest) })) },
      300,
    );
  }

  /**
   * One version's signed record, current or earlier, so a command copied before an update still
   * verifies. `wanted` is the folder digest or its first 12 characters or more. The client
   * checks the signed blocklist itself.
   */
  async function signedVersion(id: string, wanted: string): Promise<Result> {
    if (!/^[0-9a-f]{12,64}$/.test(wanted)) throw new HttpError(400, "invalid-digest");
    await listedItem(id);
    const matches = (await repo.listVersions(id, MAX_VERSIONS)).filter((v) => v.digest.startsWith(wanted));
    const stored = matches.length === 1 ? await repo.getSignature("version", `${id}|${matches[0]!.digest}`, keyId) : null;
    if (!stored) throw new HttpError(404, "not-found");
    return ok({ record: stored.payload, signature: stored.signature, keyId: stored.keyId }, 300);
  }

  async function events(params: URLSearchParams): Promise<Result> {
    const since = intParam(params, "since", 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(params, "limit", MAX_LIMIT, 1, MAX_LIMIT);
    const list = await repo.eventsSince(since, limit);
    return ok({ events: list, next: list.at(-1)?.seq ?? since }, 60);
  }

  async function blocklist(): Promise<Result> {
    const stored = await repo.getSignature("blocklist", "blocklist", keyId);
    if (!stored) return { status: 503, body: { error: "blocklist-unavailable" }, cache: "no-store" };
    return ok({ record: stored.payload, signature: stored.signature, keyId: stored.keyId }, 60);
  }

  async function verify(params: URLSearchParams): Promise<Result> {
    const itemId = textParam(params, "item", MAX_ID_LENGTH);
    const digest = textParam(params, "digest", 100);
    if (itemId === undefined || digest === undefined) throw new HttpError(400, "item-and-digest-required");
    if (!isValidItemId(itemId)) throw new HttpError(400, "invalid-item");
    if (!/^[0-9a-f]{64}$/.test(digest)) return ok({ match: false, blocked: false }, 300);
    const [item, flags] = await Promise.all([repo.getItem(itemId), repo.getFlags()]);
    if (!item || !visible(item, flags.firstPartyOnly)) return ok({ match: false, blocked: false }, 300);
    const [version, blocks] = await Promise.all([repo.getVersion(itemId, digest), repo.blocklist()]);
    return ok({ match: version !== null, blocked: blockedIn(blocks, itemId, digest) }, 300);
  }

  async function dispatch(path: string, params: URLSearchParams, ctx: { route: string }): Promise<Result> {
    const parts = path.split("/");
    const route = (pattern: string): void => {
      ctx.route = pattern;
    };
    if (path === "/health") {
      route("/health");
      return ok({ ok: true }, "no-store");
    }
    if (parts[0] === "" && parts[1] === "api" && parts[2] === "v1") {
      const rest = parts.slice(3);
      if (rest.length === 1) {
        switch (rest[0]) {
          case "items":
            route("/api/v1/items");
            return search(params);
          case "tags":
            route("/api/v1/tags");
            return tags(params);
          case "contents":
            route("/api/v1/contents");
            return contents();
          case "stats":
            route("/api/v1/stats");
            return stats();
          case "plugins":
            route("/api/v1/plugins");
            return search(params, "plugin");
          case "events":
            route("/api/v1/events");
            return events(params);
          case "blocklist":
            route("/api/v1/blocklist");
            return blocklist();
          case "verify":
            route("/api/v1/verify");
            return verify(params);
        }
      } else if (rest[0] === "items" && rest.length === 2) {
        route("/api/v1/items/:id");
        return detail(decodeId(rest[1]!));
      } else if (rest[0] === "items" && rest.length === 3 && rest[2] === "versions") {
        route("/api/v1/items/:id/versions");
        return versions(decodeId(rest[1]!));
      } else if (rest[0] === "items" && rest.length === 4 && rest[2] === "versions") {
        route("/api/v1/items/:id/versions/:digest");
        return signedVersion(decodeId(rest[1]!), rest[3]!);
      }
    }
    throw new HttpError(404, "not-found");
  }

  /** Writes the response and returns the status actually sent: an oversized body turns into a 500. */
  function send(request: IncomingMessage, response: ServerResponse, status: number, body: unknown, cache: CacheSeconds, extra: Record<string, string> = {}): number {
    let text = JSON.stringify(body);
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
      status = 500;
      cache = "no-store";
      text = JSON.stringify({ error: "response-too-large" });
    }
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(text),
      "Cache-Control": status === 200 && cache !== "no-store" ? `public, max-age=${cache}` : "no-store",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    });
    response.end(request.method === "HEAD" ? undefined : text);
    return status;
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? "GET";
    const ctx = { route: "(unmatched)" };
    let status: number;
    let failure: { errorClass?: string; errorCode?: string } = {};
    try {
      if (method !== "GET" && method !== "HEAD") {
        status = 405;
        send(request, response, 405, { error: "method-not-allowed" }, "no-store", { Allow: "GET, HEAD" });
      } else {
        const raw = request.url ?? "/";
        const q = raw.indexOf("?");
        const path = q === -1 ? raw : raw.slice(0, q);
        const result = await dispatch(path, new URLSearchParams(q === -1 ? "" : raw.slice(q + 1)), ctx);
        status = send(request, response, result.status, result.body, result.cache);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        status = send(request, response, error.status, { error: error.code }, "no-store");
      } else if (error instanceof Busy) {
        status = send(request, response, 503, { error: "busy" }, "no-store", { "Retry-After": "5" });
      } else {
        status = send(request, response, 500, { error: "internal" }, "no-store");
        failure = describeFailure(error);
      }
    }
    try {
      options.log?.({ method, route: ctx.route, status, ...failure });
    } catch {
      // A throwing logger must not take the process down.
    }
  };
}
