const API = "https://api.github.com";

export class RateLimited extends Error {
  resetAt: string;
  constructor(resetAt: string, message = "GitHub rate limit or call budget reached") {
    super(message);
    this.name = "RateLimited";
    this.resetAt = resetAt;
  }
}

export interface RepoMeta {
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
  archive(repo: string, commit: string): Promise<Uint8Array>;
  searchCode(query: string, page: number): Promise<string[]>;
  callsUsed(): number;
}

export class GitHubClient implements GitHubApi {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #budget: number;
  #used = 0;
  #resetAt = new Date(Date.now() + 3600_000).toISOString();

  constructor(opts: { token: string; fetch?: typeof fetch; budget: number }) {
    this.#token = opts.token;
    this.#fetch = opts.fetch ?? globalThis.fetch;
    this.#budget = opts.budget;
  }

  callsUsed(): number {
    return this.#used;
  }

  async #call(path: string, extra: Record<string, string> = {}): Promise<Response> {
    if (this.#used >= this.#budget) throw new RateLimited(this.#resetAt, "GitHub call budget spent");
    this.#used++;
    const res = await this.#fetch(`${API}${path}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "harness-kit-index-service",
        ...extra,
        Authorization: `Bearer ${this.#token}`,
      },
    });
    const reset = res.headers.get("x-ratelimit-reset");
    if (reset && /^\d+$/.test(reset)) this.#resetAt = new Date(Number(reset) * 1000).toISOString();
    const limited =
      (res.status === 403 || res.status === 429) &&
      (res.headers.get("x-ratelimit-remaining") === "0" || res.status === 429 || res.headers.has("retry-after"));
    if (limited) throw new RateLimited(this.#resetAt);
    return res;
  }

  #fail(what: string, res: Response): never {
    throw new Error(`GitHub ${what} failed: HTTP ${res.status}`);
  }

  async headCommit(repo: string, etag?: string): Promise<HeadResult> {
    const res = await this.#call(`/repos/${repo}/commits/HEAD`, etag ? { "If-None-Match": etag } : {});
    if (res.status === 304) return { status: "unchanged" };
    if (res.status === 404 || res.status === 451) return { status: "gone" };
    if (!res.ok) this.#fail("headCommit", res);
    const body = (await res.json()) as { sha: string };
    return { status: "changed", commit: body.sha, etag: res.headers.get("etag") ?? "" };
  }

  async repoMeta(repo: string): Promise<RepoMeta> {
    const res = await this.#call(`/repos/${repo}`);
    if (!res.ok) this.#fail("repoMeta", res);
    const b = (await res.json()) as {
      stargazers_count: number;
      license?: { spdx_id?: string } | null;
      pushed_at: string;
      created_at: string;
      fork: boolean;
      parent?: { full_name: string };
    };
    const out: RepoMeta = { stars: b.stargazers_count, pushedAt: b.pushed_at, createdAt: b.created_at, fork: b.fork };
    if (b.license?.spdx_id) out.license = b.license.spdx_id;
    if (b.parent?.full_name) out.parent = b.parent.full_name;
    return out;
  }

  async archive(repo: string, commit: string): Promise<Uint8Array> {
    const res = await this.#call(`/repos/${repo}/tarball/${commit}`);
    if (!res.ok) this.#fail("archive", res);
    return new Uint8Array(await res.arrayBuffer());
  }

  async searchCode(query: string, page: number): Promise<string[]> {
    const res = await this.#call(`/search/code?q=${encodeURIComponent(query)}&per_page=100&page=${page}`);
    if (!res.ok) this.#fail("searchCode", res);
    const b = (await res.json()) as { items: Array<{ repository: { full_name: string } }> };
    return [...new Set(b.items.map((i) => i.repository.full_name))];
  }
}
