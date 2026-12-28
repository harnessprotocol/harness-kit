import type { RepoHead } from "./types.js";

const API = "https://api.github.com";

export class RateLimited extends Error {
  resetAt: string;
  constructor(resetAt: string, message = "GitHub rate limit or call budget reached") {
    super(message);
    this.name = "RateLimited";
    this.resetAt = resetAt;
  }
}

export class ArchiveTooLarge extends Error {
  constructor(public readonly limit: number) {
    super(`archive exceeds ${limit} bytes`);
    this.name = "ArchiveTooLarge";
  }
}

const MAX_ERROR_BODY = 64 * 1024;
/** Largest repo download, compressed. Held whole in memory while the repo is processed. */
export const DEFAULT_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
/** A download's own time limit, body included. The crawl's item limit still cuts it off sooner. */
const ARCHIVE_TIMEOUT_MS = 90_000;
/** Code search allows 10 requests a minute; this keeps under it. */
export const SEARCH_INTERVAL_MS = 10_000;
/** Wait after a refusal that names no time, doubled on each refusal in a row. */
export const BASE_WAIT_MS = 60_000;
/** Refusals in a row on one quota before giving up on it. */
export const MAX_REFUSALS = 5;

type Quota = "core" | "search" | "graphql";
/**
 * Repos asked about in one GraphQL query. At 100 GitHub answered 502 after about 11 s and each half
 * then took about 6 s (measured 2026-12-28), so half of the check's time went on failed requests.
 */
export const REFRESH_BATCH = 50;

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  try {
    while (n < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

export interface RepoMeta {
  /** GitHub's numeric repo id: unlike the name, it never moves to a new repo. */
  id?: number;
  stars: number;
  license?: string;
  pushedAt: string;
  createdAt: string;
  fork: boolean;
  parent?: string;
  archived?: boolean;
  topics?: string[];
}

export type HeadResult =
  | { status: "unchanged" }
  | { status: "changed"; commit: string; etag: string }
  | { status: "gone" };

export type SearchKind = "code" | "repo";

export interface SearchPage {
  repos: string[];
  total: number;
}

/** Results per search page, and the most a search returns however it is paged. */
export const SEARCH_PAGE_SIZE = 100;
export const SEARCH_RESULT_CAP = 1000;
export const MAX_SEARCH_PAGES = SEARCH_RESULT_CAP / SEARCH_PAGE_SIZE;

export interface GitHubApi {
  headCommit(repo: string, etag?: string): Promise<HeadResult>;
  repoMeta(repo: string): Promise<RepoMeta>;
  archive(repo: string, commit: string, signal?: AbortSignal): Promise<Uint8Array>;
  /** Whether `path` (a file, link or folder) exists in the repo at `commit`. */
  hasFile(repo: string, commit: string, path: string): Promise<boolean>;
  /**
   * One page (SEARCH_PAGE_SIZE results) of a code search (`code`) or repository search
   * (`repo`): the repos on it, once each, and how many results GitHub reports in all.
   */
  search(kind: SearchKind, query: string, page: number): Promise<SearchPage>;
  /**
   * Stars, last push, archived flag, topics and default-branch commit of up to REFRESH_BATCH
   * repos in one request, keyed by the name as given; null for a repo that is gone. Optional:
   * without it every repo is walked.
   */
  refreshRepos?(names: string[]): Promise<Map<string, RepoHead | null>>;
  callsUsed(): number;
  /** Rate-limit waits must end by `until` (epoch ms) as well; undefined lifts it. */
  limitWaits?(until: number | undefined): void;
}

export class GitHubClient implements GitHubApi {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #budget: number;
  readonly #maxArchiveBytes: number;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #waitUntil: number | undefined;
  readonly #searchIntervalMs: number;
  #used = 0;
  #resetAt: string;
  readonly #refusals: Record<Quota, number> = { core: 0, search: 0, graphql: 0 };
  #lastSearch = -Infinity;
  #limit: number | undefined;

  /**
   * `waitUntil` (epoch ms): a refusal whose wait ends by then is waited out and the request
   * sent again; without it, every refusal throws RateLimited at once.
   */
  constructor(opts: {
    token: string;
    fetch?: typeof fetch;
    budget: number;
    maxArchiveBytes?: number;
    requestTimeoutMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    waitUntil?: number;
    searchIntervalMs?: number;
  }) {
    this.#maxArchiveBytes = opts.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
    this.#timeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.#token = opts.token;
    this.#fetch = opts.fetch ?? globalThis.fetch;
    this.#budget = opts.budget;
    this.#now = opts.now ?? Date.now;
    this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#waitUntil = opts.waitUntil;
    this.#searchIntervalMs = opts.searchIntervalMs ?? SEARCH_INTERVAL_MS;
    this.#resetAt = new Date(this.#now() + 3600_000).toISOString();
  }

  callsUsed(): number {
    return this.#used;
  }

  limitWaits(until: number | undefined): void {
    this.#limit = until;
  }

  async #call(path: string, extra: Record<string, string> = {}, signal?: AbortSignal, body?: string, timeoutMs?: number): Promise<Response> {
    const quota: Quota = path.startsWith("/search/") ? "search" : path === "/graphql" ? "graphql" : "core";
    for (;;) {
      if (this.#used >= this.#budget) throw new RateLimited(this.#resetAt, "GitHub call budget spent");
      if (quota === "search") {
        const due = this.#lastSearch + this.#searchIntervalMs - this.#now();
        if (due > 0) await this.#sleep(due);
        this.#lastSearch = this.#now();
      }
      this.#used++;
      const res = await this.#send(path, extra, signal, body, timeoutMs);
      const refused = await this.#refusal(res);
      if (refused === undefined) {
        this.#refusals[quota] = 0;
        return res;
      }
      // Doubles on each refusal in a row, never shorter than GitHub asked.
      const strikes = ++this.#refusals[quota];
      const wait = Math.max(refused.waitMs, BASE_WAIT_MS * 2 ** (strikes - 1));
      this.#resetAt = refused.resetAt ?? new Date(this.#now() + wait).toISOString();
      const end = this.#now() + wait;
      if (this.#waitUntil === undefined || strikes >= MAX_REFUSALS || end > this.#waitUntil || (this.#limit !== undefined && end > this.#limit)) {
        this.#refusals[quota] = 0;
        throw new RateLimited(this.#resetAt);
      }
      await this.#sleep(wait);
      if (signal?.aborted) throw signal.reason;
    }
  }

  async #send(path: string, extra: Record<string, string>, signal?: AbortSignal, body?: string, timeoutMs = this.#timeoutMs): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await this.#fetch(`${API}${path}`, {
      ...(body !== undefined ? { method: "POST", body } : {}),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "harness-kit-index-service",
        ...extra,
        Authorization: `Bearer ${this.#token}`,
      },
    });
    // A conditional request answered 304 does not count against GitHub's rate limit, so it
    // does not count against the run's budget either.
    if (res.status === 304) this.#used--;
    return res;
  }

  /**
   * For a rate-limit refusal, how long GitHub asks to wait (0 when it names no time) and the
   * reset time it named, if any; otherwise undefined.
   */
  async #refusal(res: Response): Promise<{ waitMs: number; resetAt?: string } | undefined> {
    if (res.status !== 403 && res.status !== 429) return undefined;
    const retryAfter = res.headers.get("retry-after");
    const reset = res.headers.get("x-ratelimit-reset");
    let limited = res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0" || retryAfter !== null;
    if (!limited) limited = /secondary rate limit|abuse detection/i.test(await readCapped(res, MAX_ERROR_BODY));
    else await res.body?.cancel().catch(() => {});
    if (!limited) return undefined;
    if (retryAfter && /^\d+$/.test(retryAfter)) return { waitMs: Number(retryAfter) * 1000 };
    if (reset && /^\d+$/.test(reset)) {
      const at = Number(reset) * 1000;
      return { waitMs: Math.max(0, at - this.#now()), resetAt: new Date(at).toISOString() };
    }
    return { waitMs: 0 };
  }

  #fail(what: string, res: Response): never {
    throw new Error(`GitHub ${what} failed: HTTP ${res.status}`);
  }

  async headCommit(repo: string, etag?: string): Promise<HeadResult> {
    // The sha media type returns the bare commit id (no patch bodies) and still honours ETags.
    const res = await this.#call(`/repos/${repo}/commits/HEAD`, {
      Accept: "application/vnd.github.sha",
      ...(etag ? { "If-None-Match": etag } : {}),
    });
    if (res.status === 304) return { status: "unchanged" };
    if (res.status === 404 || res.status === 451) {
      await res.body?.cancel().catch(() => {});
      return { status: "gone" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      this.#fail("headCommit", res);
    }
    const sha = (await readCapped(res, 256)).trim();
    if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error("GitHub headCommit returned an unexpected body");
    return { status: "changed", commit: sha, etag: res.headers.get("etag") ?? "" };
  }

  async repoMeta(repo: string): Promise<RepoMeta> {
    const res = await this.#call(`/repos/${repo}`);
    if (!res.ok) this.#fail("repoMeta", res);
    const b = (await res.json()) as {
      id?: unknown;
      stargazers_count: number;
      license?: { spdx_id?: string } | null;
      pushed_at: string;
      created_at: string;
      fork: boolean;
      parent?: { full_name: string };
      archived?: unknown;
      topics?: unknown;
    };
    const out: RepoMeta = {
      ...(typeof b.id === "number" && Number.isSafeInteger(b.id) ? { id: b.id } : {}),
      stars: b.stargazers_count,
      pushedAt: b.pushed_at,
      createdAt: b.created_at,
      fork: b.fork,
    };
    if (b.license?.spdx_id) out.license = b.license.spdx_id;
    if (b.parent?.full_name) out.parent = b.parent.full_name;
    if (typeof b.archived === "boolean") out.archived = b.archived;
    if (Array.isArray(b.topics)) out.topics = b.topics.filter((t): t is string => typeof t === "string");
    return out;
  }

  async archive(repo: string, commit: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.#call(`/repos/${repo}/tarball/${commit}`, {}, signal, undefined, Math.max(this.#timeoutMs, ARCHIVE_TIMEOUT_MS));
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      this.#fail("archive", res);
    }
    const max = this.#maxArchiveBytes;
    const declared = Number(res.headers.get("content-length"));
    if (declared > max) {
      await res.body?.cancel().catch(() => {});
      throw new ArchiveTooLarge(max);
    }
    if (!res.body) return new Uint8Array();
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) {
        await reader.cancel().catch(() => {});
        throw new ArchiveTooLarge(max);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(n);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  async hasFile(repo: string, commit: string, path: string): Promise<boolean> {
    const res = await this.#call(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(commit)}`);
    await res.body?.cancel().catch(() => {});
    if (res.status === 404) return false;
    if (!res.ok) this.#fail("hasFile", res);
    return true;
  }

  async refreshRepos(names: string[]): Promise<Map<string, RepoHead | null>> {
    if (names.length > REFRESH_BATCH) throw new Error(`refreshRepos takes at most ${REFRESH_BATCH} repos`);
    const out = new Map<string, RepoHead | null>();
    if (names.length === 0) return out;
    const vars: Record<string, string> = {};
    const decls: string[] = [];
    const fields: string[] = [];
    names.forEach((n, i) => {
      const [owner, name] = n.split("/");
      vars[`o${i}`] = owner ?? "";
      vars[`n${i}`] = name ?? "";
      decls.push(`$o${i}: String!, $n${i}: String!`);
      fields.push(`r${i}: repository(owner: $o${i}, name: $n${i}) { stargazerCount pushedAt isArchived repositoryTopics(first: 20) { nodes { topic { name } } } defaultBranchRef { target { oid } } }`);
    });
    const query = `query(${decls.join(", ")}) { ${fields.join(" ")} }`;
    const res = await this.#call("/graphql", { "Content-Type": "application/json" }, undefined, JSON.stringify({ query, variables: vars }));
    if (!res.ok) this.#fail("refreshRepos", res);
    const b = (await res.json()) as {
      data?: Record<
        string,
        {
          stargazerCount?: unknown;
          pushedAt?: unknown;
          isArchived?: unknown;
          repositoryTopics?: { nodes?: Array<{ topic?: { name?: unknown } } | null> } | null;
          defaultBranchRef?: { target?: { oid?: unknown } } | null;
        } | null
      > | null;
      errors?: Array<{ type?: string; path?: unknown[] }>;
    };
    // A rate limit inside a 200 answer stops the batch like a refusal would.
    if (b.errors?.some((e) => e.type === "RATE_LIMITED")) throw new RateLimited(new Date(this.#now() + BASE_WAIT_MS).toISOString());
    if (!b.data) throw new Error("GitHub refreshRepos returned no data");
    names.forEach((n, i) => {
      const r = b.data![`r${i}`];
      if (r === null || r === undefined) {
        // Null for gone, renamed, blocked or failed alike: the walk asks GitHub per repo and decides.
        // Only NOT_FOUND says the repo does not exist.
        const gone = b.errors?.some((e) => e.type === "NOT_FOUND" && e.path?.[0] === `r${i}`);
        out.set(n, gone ? { head: null, stars: 0, gone: true } : null);
        return;
      }
      const oid = r.defaultBranchRef?.target?.oid;
      const stars = typeof r.stargazerCount === "number" && Number.isSafeInteger(r.stargazerCount) ? r.stargazerCount : 0;
      const pushed = typeof r.pushedAt === "string" && !Number.isNaN(Date.parse(r.pushedAt)) ? new Date(r.pushedAt).toISOString() : undefined;
      const topics = r.repositoryTopics?.nodes?.map((t) => t?.topic?.name).filter((t): t is string => typeof t === "string");
      out.set(n, {
        head: typeof oid === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(oid) ? oid : null,
        stars,
        ...(pushed !== undefined ? { pushedAt: pushed } : {}),
        ...(typeof r.isArchived === "boolean" ? { archived: r.isArchived } : {}),
        ...(topics !== undefined ? { topics } : {}),
      });
    });
    return out;
  }

  async search(kind: SearchKind, query: string, page: number): Promise<SearchPage> {
    const path = kind === "code" ? "code" : "repositories";
    const res = await this.#call(`/search/${path}?q=${encodeURIComponent(query)}&per_page=${SEARCH_PAGE_SIZE}&page=${page}`);
    if (!res.ok) this.#fail("search", res);
    const b = (await res.json()) as {
      total_count?: number;
      items: Array<{ full_name?: string; repository?: { full_name: string } }>;
    };
    const names = b.items.map((i) => (kind === "code" ? i.repository?.full_name : i.full_name)).filter((n): n is string => typeof n === "string");
    return { repos: [...new Set(names)], total: typeof b.total_count === "number" ? b.total_count : 0 };
  }
}
