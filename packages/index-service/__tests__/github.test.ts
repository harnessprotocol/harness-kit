import { describe, it, expect } from "vitest";
import { GitHubClient, RateLimited, ArchiveTooLarge } from "../src/github.js";

type Call = { url: string; init: RequestInit };
function stub(responses: Array<Response | (() => Response)>) {
  const calls: Call[] = [];
  let i = 0;
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const r = responses[Math.min(i++, responses.length - 1)];
    return typeof r === "function" ? r() : r;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

describe("GitHubClient", () => {
  it("headCommit sends If-None-Match and maps 304 to unchanged", async () => {
    const s = stub([new Response(null, { status: 304 })]);
    const c = new GitHubClient({ token: "test-token", fetch: s.fetch, budget: 5 });
    expect(await c.headCommit("o/r", 'W/"abc"')).toEqual({ status: "unchanged" });
    expect((s.calls[0].init.headers as Record<string, string>)["If-None-Match"]).toBe('W/"abc"');
    expect((s.calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    expect((s.calls[0].init.headers as Record<string, string>).Accept).toBe("application/vnd.github.sha");
    // A 304 does not spend the budget.
    expect(c.callsUsed()).toBe(0);
  });

  it("304s never exhaust the budget", async () => {
    const s = stub([() => new Response(null, { status: 304 })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 1 });
    for (let i = 0; i < 5; i++) expect(await c.headCommit("o/r", "e")).toEqual({ status: "unchanged" });
    expect(s.calls.length).toBe(5);
  });

  it("headCommit rejects a body that is not a commit id", async () => {
    const s = stub([new Response("<html>", { status: 200 })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    await expect(c.headCommit("o/r")).rejects.toThrow("unexpected body");
  });

  it("headCommit returns changed with commit and etag", async () => {
    const s = stub([new Response("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n", { status: 200, headers: { etag: 'W/"e1"' } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.headCommit("o/r")).toEqual({ status: "changed", commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", etag: 'W/"e1"' });
  });

  it("maps 404 and 451 to gone", async () => {
    for (const status of [404, 451]) {
      const s = stub([new Response("{}", { status })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      expect(await c.headCommit("o/r")).toEqual({ status: "gone" });
    }
  });

  it("budget: third call throws RateLimited", async () => {
    const s = stub([() => new Response("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { headers: { etag: "e" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 2 });
    await c.headCommit("o/r");
    await c.headCommit("o/r");
    await expect(c.headCommit("o/r")).rejects.toBeInstanceOf(RateLimited);
    expect(c.callsUsed()).toBe(2);
    expect(s.calls.length).toBe(2);
  });

  it("403 with remaining 0 throws RateLimited with resetAt", async () => {
    const s = stub([new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000000" } })]);
    const c = new GitHubClient({ token: "secret-xyz", fetch: s.fetch, budget: 5 });
    const err = await c.headCommit("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimited);
    expect(err.resetAt).toBe("2023-11-14T22:13:20.000Z");
    expect(String(err.message)).not.toContain("secret-xyz");
  });

  it("repoMeta maps fields", async () => {
    const s = stub([json({ stargazers_count: 7, license: { spdx_id: "MIT" }, pushed_at: "p", created_at: "c", fork: true, parent: { full_name: "x/y" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.repoMeta("o/r")).toEqual({ stars: 7, license: "MIT", pushedAt: "p", createdAt: "c", fork: true, parent: "x/y" });
  });

  it("repoMeta reads the archived flag and the topics", async () => {
    const s = stub([json({ stargazers_count: 1, pushed_at: "p", created_at: "c", fork: false, archived: true, topics: ["claude-skills", 5] })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.repoMeta("o/r")).toMatchObject({ archived: true, topics: ["claude-skills"] });
  });

  it("repoMeta keeps the numeric repo id", async () => {
    const s = stub([json({ id: 42, stargazers_count: 1, pushed_at: "p", created_at: "c", fork: false })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.repoMeta("o/r")).toEqual({ id: 42, stars: 1, pushedAt: "p", createdAt: "c", fork: false });
  });

  it("hasFile asks the contents API at a commit and maps 200 and 404", async () => {
    const s = stub([json({ type: "file" }), new Response("", { status: 404 }), new Response("", { status: 500 })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.hasFile("o/r", "abc", ".harness-noindex")).toBe(true);
    expect(s.calls[0].url).toBe("https://api.github.com/repos/o/r/contents/.harness-noindex?ref=abc");
    expect(await c.hasFile("o/r", "abc", ".harness-noindex")).toBe(false);
    await expect(c.hasFile("o/r", "abc", ".harness-noindex")).rejects.toThrow(/500/);
  });

  it("archive returns bytes and code search returns unique repos and the reported total", async () => {
    const s = stub([new Response(new Uint8Array([1, 2, 3])), json({ total_count: 1234, items: [{ repository: { full_name: "a/b" } }, { repository: { full_name: "a/b" } }, { repository: { full_name: "c/d" } }] })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(Array.from(await c.archive("o/r", "abc"))).toEqual([1, 2, 3]);
    expect(await c.search("code", "filename:SKILL.md size:0..10", 2)).toEqual({ repos: ["a/b", "c/d"], total: 1234 });
    expect(s.calls[1].url).toBe("https://api.github.com/search/code?q=filename%3ASKILL.md%20size%3A0..10&per_page=100&page=2");
  });

  it("repository search reads repo names from the repositories endpoint", async () => {
    const s = stub([json({ total_count: 2, items: [{ full_name: "a/b" }, { full_name: "c/d" }] })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.search("repo", "topic:x created:2025-01-01..2025-01-31", 1)).toEqual({ repos: ["a/b", "c/d"], total: 2 });
    expect(s.calls[0].url).toContain("/search/repositories?q=topic%3Ax");
  });

  it("non-ok errors do not leak the token", async () => {
    const s = stub([new Response("boom", { status: 500 })]);
    const c = new GitHubClient({ token: "secret-xyz", fetch: s.fetch, budget: 5 });
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).not.toContain("secret-xyz");
  });

  it("archive over the cap throws ArchiveTooLarge without reading the rest", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        pulled++;
        ctl.enqueue(new Uint8Array(1024));
        if (pulled > 100000) ctl.close();
      },
    });
    const s = stub([new Response(body)]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5, maxArchiveBytes: 4096 });
    await expect(c.archive("o/r", "abc")).rejects.toBeInstanceOf(ArchiveTooLarge);
    expect(pulled).toBeLessThan(20);
  });

  const hang = (() =>
    ({ fetch: ((_u: string, init: RequestInit) =>
      new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason)))) as unknown as typeof globalThis.fetch }));

  it("a fetch that never resolves rejects within the timeout", async () => {
    const c = new GitHubClient({ token: "t", fetch: hang().fetch, budget: 5, requestTimeoutMs: 30 });
    await expect(c.repoMeta("o/r")).rejects.toBeDefined();
  });

  it("caller abort rejects", async () => {
    const c = new GitHubClient({ token: "t", fetch: hang().fetch, budget: 5 });
    const ac = new AbortController();
    const p = c.archive("o/r", "abc", ac.signal);
    ac.abort(new Error("deadline"));
    await expect(p).rejects.toThrow("deadline");
  });

  it("403 with retry-after is RateLimited, resetAt = now + seconds", async () => {
    const s = stub([new Response("{}", { status: 403, headers: { "retry-after": "120", "x-ratelimit-remaining": "50" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    const t0 = Date.now();
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimited);
    const d = Date.parse(err.resetAt) - t0;
    expect(d).toBeGreaterThanOrEqual(119_000);
    expect(d).toBeLessThan(125_000);
  });

  it("403 secondary-rate-limit body without headers is RateLimited, +60s", async () => {
    const s = stub([new Response(JSON.stringify({ message: "You have exceeded a Secondary Rate Limit." }), { status: 403, headers: { "x-ratelimit-remaining": "50" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    const t0 = Date.now();
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimited);
    const d = Date.parse(err.resetAt) - t0;
    expect(d).toBeGreaterThanOrEqual(59_000);
    expect(d).toBeLessThan(65_000);
  });

  it("secondary limit uses x-ratelimit-reset when present; abuse detection matches", async () => {
    const s = stub([new Response("abuse detection mechanism", { status: 403, headers: { "x-ratelimit-remaining": "9", "x-ratelimit-reset": "1700000000" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimited);
    expect(err.resetAt).toBe("2023-11-14T22:13:20.000Z");
  });

  it("plain 403 stays a generic error", async () => {
    const s = stub([new Response("forbidden", { status: 403, headers: { "x-ratelimit-remaining": "50" } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).not.toBeInstanceOf(RateLimited);
    expect(err.message).toContain("403");
  });

  describe("refreshRepos", () => {
    const sha = "b".repeat(40);
    it("asks about many repos in one POST with variables, and reads heads and stars", async () => {
      const s = stub([json({ data: { r0: { stargazerCount: 12, defaultBranchRef: { target: { oid: sha } } }, r1: null, r2: { stargazerCount: 0, defaultBranchRef: null } } })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      const out = await c.refreshRepos(["o/a", "o/gone", "o/empty"]);
      expect(out.get("o/a")).toEqual({ head: sha, stars: 12 });
      expect(out.get("o/gone")).toBeNull();
      expect(out.get("o/empty")).toEqual({ head: null, stars: 0 });
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0].url).toBe("https://api.github.com/graphql");
      expect(s.calls[0].init.method).toBe("POST");
      const body = JSON.parse(String(s.calls[0].init.body));
      expect(body.variables).toMatchObject({ o0: "o", n0: "a", o1: "o", n1: "gone" });
      // Names travel only as variables, never inside the query text.
      expect(body.query).not.toContain("gone");
    });

    it("marks a repo gone only on NOT_FOUND", async () => {
      const s = stub([json({ data: { r0: null, r1: null }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      const out = await c.refreshRepos(["o/gone", "o/failed"]);
      expect(out.get("o/gone")).toEqual({ head: null, stars: 0, gone: true });
      expect(out.get("o/failed")).toBeNull();
    });

    it("reads the last push, the archived flag and the topics the listing bar needs", async () => {
      const repoNode = {
        stargazerCount: 2,
        pushedAt: "2026-11-01T10:00:00Z",
        isArchived: true,
        repositoryTopics: { nodes: [{ topic: { name: "agent-skills" } }, null, { topic: {} }] },
        defaultBranchRef: { target: { oid: sha } },
      };
      const s = stub([json({ data: { r0: repoNode, r1: { stargazerCount: 1, pushedAt: "not a date", defaultBranchRef: null } } })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      const out = await c.refreshRepos(["o/a", "o/b"]);
      expect(out.get("o/a")).toEqual({ head: sha, stars: 2, pushedAt: "2026-11-01T10:00:00.000Z", archived: true, topics: ["agent-skills"] });
      expect(out.get("o/b")).toEqual({ head: null, stars: 1 });
      expect(JSON.parse(String(s.calls[0].init.body)).query).toContain("isArchived");
    });

    it("a rate limit inside a 200 answer throws RateLimited", async () => {
      const s = stub([json({ data: null, errors: [{ type: "RATE_LIMITED" }] })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      await expect(c.refreshRepos(["o/a"])).rejects.toBeInstanceOf(RateLimited);
    });

    it("refuses more than one batch", async () => {
      const c = new GitHubClient({ token: "t", fetch: stub([json({})]).fetch, budget: 5 });
      await expect(c.refreshRepos(Array.from({ length: 101 }, (_, i) => `o/r${i}`))).rejects.toThrow("at most 100");
    });
  });

  describe("pacing and waiting", () => {
    const SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ok = () => new Response(SHA, { headers: { etag: "e" } });
    const refused = (headers: Record<string, string> = { "retry-after": "30" }) => () =>
      new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "9", ...headers } });
    function client(responses: Array<() => Response>, opts: { waitUntil?: number } = {}) {
      let t = 1_000_000;
      const slept: number[] = [];
      const s = stub(responses);
      const c = new GitHubClient({
        token: "t",
        fetch: s.fetch,
        budget: 100,
        now: () => t,
        sleep: async (ms) => {
          slept.push(ms);
          t += ms;
        },
        waitUntil: "waitUntil" in opts ? opts.waitUntil : t + 3_600_000,
      });
      return { c, slept, calls: s.calls };
    }

    it("waits out a refusal for at least a minute and sends the request again", async () => {
      const { c, slept, calls } = client([refused(), ok]);
      expect(await c.headCommit("o/r")).toMatchObject({ status: "changed" });
      expect(slept).toEqual([60_000]);
      expect(calls).toHaveLength(2);
    });

    it("waits as long as GitHub asks when that is longer", async () => {
      const { c, slept } = client([refused({ "retry-after": "300" }), ok]);
      await c.headCommit("o/r");
      expect(slept).toEqual([300_000]);
    });

    it("doubles the wait on refusals in a row and gives up after five", async () => {
      const { c, slept, calls } = client([refused()]);
      await expect(c.headCommit("o/r")).rejects.toBeInstanceOf(RateLimited);
      expect(slept).toEqual([60_000, 120_000, 240_000, 480_000]);
      expect(calls).toHaveLength(5);
    });

    it("a success resets the doubling", async () => {
      const { c, slept } = client([refused(), ok, refused(), ok]);
      await c.headCommit("o/r");
      await c.headCommit("o/r");
      expect(slept).toEqual([60_000, 60_000]);
    });

    it("does not wait past the deadline", async () => {
      const { c, slept } = client([refused({ "retry-after": "600" }), ok], { waitUntil: 1_000_000 + 300_000 });
      await expect(c.headCommit("o/r")).rejects.toBeInstanceOf(RateLimited);
      expect(slept).toEqual([]);
    });

    it("does not wait past a limit the caller sets, and starts counting again after giving up", async () => {
      const { c, slept } = client([refused(), refused(), ok]);
      c.limitWaits(1_000_000 + 30_000);
      await expect(c.headCommit("o/r")).rejects.toBeInstanceOf(RateLimited);
      c.limitWaits(undefined);
      expect(await c.headCommit("o/r")).toMatchObject({ status: "changed" });
      expect(slept).toEqual([60_000]);
    });

    it("without a deadline, a refusal throws at once", async () => {
      const { c, slept } = client([refused(), ok], { waitUntil: undefined });
      await expect(c.headCommit("o/r")).rejects.toBeInstanceOf(RateLimited);
      expect(slept).toEqual([]);
    });

    it("spaces searches ten seconds apart and leaves other calls alone", async () => {
      const page = () => json({ items: [] });
      const { c, slept } = client([page]);
      await c.search("code", "q", 1);
      await c.repoMeta("o/r").catch(() => {});
      await c.search("repo", "q", 2);
      expect(slept).toEqual([10_000]);
    });
  });
});
