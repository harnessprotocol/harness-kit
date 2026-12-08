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
}

export type HeadResult =
  | { status: "unchanged" }
  | { status: "changed"; commit: string; etag: string }
  | { status: "gone" };

export interface GitHubApi {
  headCommit(repo: string, etag?: string): Promise<HeadResult>;
  repoMeta(repo: string): Promise<RepoMeta>;
  archive(repo: string, commit: string, signal?: AbortSignal): Promise<Uint8Array>;
  /** Whether `path` (a file, link or folder) exists in the repo at `commit`. */
  hasFile(repo: string, commit: string, path: string): Promise<boolean>;
  searchCode(query: string, page: number): Promise<string[]>;
  callsUsed(): number;
}

export class GitHubClient implements GitHubApi {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #budget: number;
  readonly #maxArchiveBytes: number;
  readonly #timeoutMs: number;
  #used = 0;
  #resetAt = new Date(Date.now() + 3600_000).toISOString();

  constructor(opts: { token: string; fetch?: typeof fetch; budget: number; maxArchiveBytes?: number; requestTimeoutMs?: number }) {
    this.#maxArchiveBytes = opts.maxArchiveBytes ?? 64 * 1024 * 1024;
    this.#timeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.#token = opts.token;
    this.#fetch = opts.fetch ?? globalThis.fetch;
    this.#budget = opts.budget;
  }

  callsUsed(): number {
    return this.#used;
  }

  async #call(path: string, extra: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
    if (this.#used >= this.#budget) throw new RateLimited(this.#resetAt, "GitHub call budget spent");
    this.#used++;
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const res = await this.#fetch(`${API}${path}`, {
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
    if (res.status === 403 || res.status === 429) {
      const retryAfter = res.headers.get("retry-after");
      const reset = res.headers.get("x-ratelimit-reset");
      const resetIso = reset && /^\d+$/.test(reset) ? new Date(Number(reset) * 1000).toISOString() : undefined;
      const retrySecs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
      const when = () =>
        retrySecs !== undefined ? new Date(Date.now() + retrySecs * 1000).toISOString() : (resetIso ?? new Date(Date.now() + 60_000).toISOString());
      let limited = res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0" || retryAfter !== null;
      if (!limited) limited = /secondary rate limit|abuse detection/i.test(await readCapped(res, MAX_ERROR_BODY));
      else await res.body?.cancel().catch(() => {});
      if (limited) {
        this.#resetAt = when();
        throw new RateLimited(this.#resetAt);
      }
    }
    return res;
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
    return out;
  }

  async archive(repo: string, commit: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.#call(`/repos/${repo}/tarball/${commit}`, {}, signal);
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

  async searchCode(query: string, page: number): Promise<string[]> {
    const res = await this.#call(`/search/code?q=${encodeURIComponent(query)}&per_page=100&page=${page}`);
    if (!res.ok) this.#fail("searchCode", res);
    const b = (await res.json()) as { items: Array<{ repository: { full_name: string } }> };
    return [...new Set(b.items.map((i) => i.repository.full_name))];
  }
}
