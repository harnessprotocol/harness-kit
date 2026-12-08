import { describe, it, expect } from "vitest";
import { GitHubClient, RateLimited } from "../src/github.js";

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
  });

  it("headCommit returns changed with commit and etag", async () => {
    const s = stub([json({ sha: "deadbeef" }, { headers: { etag: 'W/"e1"' } })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(await c.headCommit("o/r")).toEqual({ status: "changed", commit: "deadbeef", etag: 'W/"e1"' });
  });

  it("maps 404 and 451 to gone", async () => {
    for (const status of [404, 451]) {
      const s = stub([new Response("{}", { status })]);
      const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
      expect(await c.headCommit("o/r")).toEqual({ status: "gone" });
    }
  });

  it("budget: third call throws RateLimited", async () => {
    const s = stub([() => json({ sha: "a" }, { headers: { etag: "e" } })]);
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

  it("archive returns bytes and searchCode returns unique repos", async () => {
    const s = stub([new Response(new Uint8Array([1, 2, 3])), json({ items: [{ repository: { full_name: "a/b" } }, { repository: { full_name: "a/b" } }, { repository: { full_name: "c/d" } }] })]);
    const c = new GitHubClient({ token: "t", fetch: s.fetch, budget: 5 });
    expect(Array.from(await c.archive("o/r", "abc"))).toEqual([1, 2, 3]);
    expect(await c.searchCode("filename:SKILL.md", 2)).toEqual(["a/b", "c/d"]);
    expect(s.calls[1].url).toContain("page=2");
  });

  it("non-ok errors do not leak the token", async () => {
    const s = stub([new Response("boom", { status: 500 })]);
    const c = new GitHubClient({ token: "secret-xyz", fetch: s.fetch, budget: 5 });
    const err = await c.repoMeta("o/r").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).not.toContain("secret-xyz");
  });
});
