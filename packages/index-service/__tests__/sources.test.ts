import { describe, it, expect } from "vitest";
import { findItemsInRepo } from "../src/sources/index.js";
import { fetchMcpRegistry } from "../src/sources/mcp-registry.js";
import { loadSeeds } from "../src/sources/seeds.js";
import { REPO_RE } from "../src/sources/common.js";
import { cleanText } from "../src/text.js";
import { isValidItemId } from "../src/ids.js";
import type { ExtractedFile } from "../src/archive.js";

const enc = new TextEncoder();
const f = (path: string, text: string): ExtractedFile => ({ path, bytes: enc.encode(text) });
const manifest = (plugins: unknown[]) => f(".claude-plugin/marketplace.json", JSON.stringify({ name: "m", plugins }));

describe("findItemsInRepo", () => {
  it("marketplace in-repo plugins", () => {
    const r = findItemsInRepo("o/r", [
      manifest([
        { name: "a", description: "A plugin", source: "./plugins/a" },
        { name: "b", description: "B plugin", source: "./plugins/b" },
      ]),
      f("plugins/a/.claude-plugin/plugin.json", "{}"),
      f("plugins/b/.claude-plugin/plugin.json", "{}"),
    ]);
    expect(r.errors).toEqual([]);
    const plugins = r.items.filter((i) => i.kind === "plugin");
    expect(plugins.map((i) => i.path)).toEqual(["plugins/a", "plugins/b"]);
    expect(plugins[0]).toMatchObject({ name: "a", description: "A plugin", repo: "o/r", via: "marketplace" });
    expect(plugins[0].files.map((x) => x.path)).toEqual(["plugins/a/.claude-plugin/plugin.json"]);
  });

  it("marketplace external source", () => {
    const r = findItemsInRepo("o/r", [
      manifest([
        { name: "x", source: { source: "github", repo: "x/y" } },
        { name: "z", source: { source: "url", url: "https://github.com/p/q.git" } },
        { name: "dup", source: { source: "github", repo: "x/y" } },
      ]),
    ]);
    expect(r.items).toEqual([]);
    expect(r.referencedRepos).toEqual(["x/y", "p/q"]);
    expect(r.errors).toEqual([]);
  });

  it("rejects unsafe, non-github and invalid sources as errors", () => {
    const r = findItemsInRepo("o/r", [
      manifest([
        { name: "up", source: "../outside" },
        { name: "abs", source: "/etc" },
        { name: "mid", source: "./a/../../b" },
        { name: "gl", source: { source: "url", url: "https://gitlab.com/a/b.git" } },
        { name: "bad", source: { source: "github", repo: "../../x" } },
        { name: "weird", source: 42 },
      ]),
    ]);
    expect(r.items).toEqual([]);
    expect(r.referencedRepos).toEqual([]);
    expect(r.errors).toEqual([
      "invalid-source:up",
      "invalid-source:abs",
      "invalid-source:mid",
      "unsupported-source:gl",
      "invalid-source:bad",
      "invalid-source:weird",
    ]);
  });

  it("F-17: lists a plugin.json folder no marketplace entry covers", () => {
    const r = findItemsInRepo("o/r", [
      manifest([{ name: "a", source: "./plugins/a" }]),
      f("plugins/a/.claude-plugin/plugin.json", "{}"),
      f("tools/b/.claude-plugin/plugin.json", JSON.stringify({ name: "bee", description: "Does b" })),
      f("tools/b/agents/x.md", "x"),
      f("node_modules/c/.claude-plugin/plugin.json", "{}"),
      f("test/fixtures/d/.claude-plugin/plugin.json", "{}"),
    ]);
    expect(r.items.map((i) => [i.path, i.name])).toEqual([["plugins/a", "a"], ["tools/b", "bee"]]);
    expect(r.items[1]).toMatchObject({ kind: "plugin", description: "Does b", via: "manifest" });
    expect(r.items[1]!.files).toHaveLength(2);
  });

  it("F-17: a repo that is one plugin is listed under its repo name, even with a broken manifest", () => {
    const r = findItemsInRepo("o/solo", [f(".claude-plugin/plugin.json", "{")]);
    expect(r.items.map((i) => [i.path, i.name])).toEqual([["", "solo"]]);
  });

  it("F-18, F-19: reads git-subdir and self-referencing sources", () => {
    const r = findItemsInRepo("o/r", [
      manifest([
        { name: "self", source: { source: "url", url: "https://github.com/O/R.git" } }, 
        { name: "sub", source: { source: "git-subdir", url: "o/r", path: "plugins/sub" } },
        { name: "far", source: { source: "git-subdir", url: "https://github.com/x/y.git", path: "p" } },
        { name: "short", source: { source: "git-subdir", url: "s/t.git", path: "p" } },
        { name: "bad", source: { source: "git-subdir", url: "x/y", path: "../up" } },
      ]),
      f("plugins/sub/agents/a.md", "a"),
    ]);
    expect(r.items.map((i) => [i.name, i.path])).toEqual([["self", ""], ["sub", "plugins/sub"]]);
    expect(r.referencedRepos).toEqual(["x/y", "s/t"]);
    expect(r.errors).toEqual(["invalid-source:bad"]);
  });

  it("standalone skills", () => {
    const r = findItemsInRepo("o/r", [
      manifest([{ name: "a", source: "./plugins/a" }]),
      f("skills/pdf/SKILL.md", "---\nname: pdf\ndescription: Make PDFs\n---\nbody"),
      f("skills/pdf/helper.py", "x"),
      f("plugins/a/.claude-plugin/plugin.json", "{}"),
      f("plugins/a/skills/pdf/SKILL.md", "---\nname: inner\ndescription: inner\n---\n"),
    ]);
    const skills = r.items.filter((i) => i.kind === "skill");
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({ name: "pdf", description: "Make PDFs", path: "skills/pdf", via: "skill" });
    expect(skills[0].files.map((x) => x.path).sort()).toEqual(["skills/pdf/SKILL.md", "skills/pdf/helper.py"]);
  });

  it("fragments", () => {
    const r = findItemsInRepo("o/r", [
      f("bundles/data.harness.yaml", 'version: "1"\nkind: fragment\nmetadata:\n  name: data\n  description: Data flow\n'),
      f("harness.yaml", 'version: "1"\nkind: profile\nmetadata:\n  name: p\n'),
    ]);
    const wf = r.items.filter((i) => i.kind === "workflow");
    expect(wf).toHaveLength(1);
    expect(wf[0]).toMatchObject({ name: "data", description: "Data flow", path: "bundles/data.harness.yaml", via: "fragment" });
    expect(r.items).toHaveLength(1);
  });

  it("noindex", () => {
    expect(findItemsInRepo("o/r", [f(".harness-noindex", "")]).noindex).toBe(true);
    expect(findItemsInRepo("o/r", [f("sub/.harness-noindex", "")]).noindex).toBe(false);
  });

  it("malformed manifest still finds other items", () => {
    const r = findItemsInRepo("o/r", [
      f(".claude-plugin/marketplace.json", "{"),
      f("skills/pdf/SKILL.md", "---\nname: pdf\ndescription: d\n---\n"),
    ]);
    expect(r.errors).toEqual(["invalid-manifest:.claude-plugin/marketplace.json"]);
    expect(r.items.map((i) => i.kind)).toEqual(["skill"]);
  });

  it("malformed yaml and skill frontmatter are collected, not thrown", () => {
    const r = findItemsInRepo("o/r", [f("a.harness.yaml", "kind: [unclosed"), f("s/SKILL.md", "---\n: : :\n---\n")]);
    expect(r.errors).toContain("invalid-yaml:a.harness.yaml");
    expect(r.items.filter((i) => i.kind === "workflow")).toEqual([]);
  });

  it("caps the repos one marketplace may reference", () => {
    const refs = Array.from({ length: 150 }, (_, i) => ({ name: `p${i}`, source: { source: "github", repo: `r/p${i}` } }));
    const r = findItemsInRepo("o/r", [manifest(refs)]);
    expect(r.referencedRepos).toHaveLength(100);
    expect(r.referencedRepos.at(-1)).toBe("r/p99");
    expect(r.errors).toEqual(["cap:references"]);
  });

  it("empty file list does not throw", () => {
    expect(findItemsInRepo("o/r", [])).toEqual({ items: [], excluded: [], referencedRepos: [], noindex: false, errors: [] });
  });
});

describe("oversized manifests", () => {
  it("does not parse frontmatter over 64 KiB, or a manifest over 1 MiB", () => {
    const keys = Array.from({ length: 10_000 }, (_, i) => `k${i}: v`).join("\n");
    const out = findItemsInRepo("o/r", [
      f("skills/a/SKILL.md", `---\nname: a-name\n${keys}\n---\nx`),
      f("x.harness.yaml", `kind: fragment\n${keys}`),
      f(".claude-plugin/marketplace.json", " ".repeat(1024 * 1024 + 1)),
    ]);
    expect(out.items.map((i) => [i.path, i.name])).toEqual([["skills/a", "a"]]);
    expect(out.errors).toEqual(expect.arrayContaining(["invalid-frontmatter:skills/a/SKILL.md", "invalid-yaml:x.harness.yaml"]));
    expect(out.errors.some((e) => e.startsWith("invalid-manifest"))).toBe(true);
  });
});

describe("fetchMcpRegistry", () => {
  const entry = (name: string, extra: Record<string, unknown> = {}) => ({
    server: { name, description: `desc ${name}`, version: "1.0.0", ...extra },
    _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } },
  });
  function stub(pages: unknown[]) {
    const urls: string[] = [];
    let i = 0;
    const fetch = (async (url: string | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify(pages[i++]), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, urls };
  }

  it("mcp registry pages and tolerates removal", async () => {
    const s = stub([
      {
        servers: [
          entry("io.github.a/one", { repository: { url: "https://github.com/a/one", source: "github" }, packages: [{ registryType: "npm" }] }),
          { server: { name: 5 } },
          entry("io.github.b/two"),
        ],
        metadata: { count: 3, nextCursor: "c2" },
      },
      { servers: [entry("io.github.c/three")], metadata: { count: 1 } },
    ]);
    const p1 = await fetchMcpRegistry(s.fetch);
    expect(s.urls[0]).toBe("https://registry.modelcontextprotocol.io/v0/servers?limit=100&version=latest");
    expect(p1.next).toBe("c2");
    expect(p1.skipped).toBe(1);
    expect(p1.servers.map((x) => x.id)).toEqual(["mcp:io.github.a/one", "mcp:io.github.b/two"]);
    expect(p1.servers[0]).toMatchObject({ name: "io.github.a/one", repo: "a/one", packages: [{ registryType: "npm" }] });
    expect(p1.servers[1].repo).toBeUndefined();
    const p2 = await fetchMcpRegistry(s.fetch, p1.next);
    expect(s.urls[1]).toContain("cursor=c2");
    expect(p2.next).toBeUndefined();
    expect(p2.servers.map((x) => x.id)).toEqual(["mcp:io.github.c/three"]);
  });

  it("serves a declared repository only when it belongs to the io.github namespace owner", async () => {
    const repo = (url: string) => ({ repository: { url, source: "github" } });
    const s = stub([
      {
        servers: [
          entry("io.github.Pop/srv", repo("https://github.com/pop/srv")),
          entry("io.github.evil/srv", repo("https://github.com/pop/srv")),
          entry("com.example/srv", repo("https://github.com/example/srv")),
        ],
        metadata: { count: 3 },
      },
    ]);
    const page = await fetchMcpRegistry(s.fetch);
    expect(page.servers.map((x) => x.repo)).toEqual(["pop/srv", undefined, undefined]);
  });

  it("throws on non-200 and on a body without a servers array", async () => {
    const bad = (async () => new Response("no", { status: 500 })) as unknown as typeof globalThis.fetch;
    await expect(fetchMcpRegistry(bad)).rejects.toThrow(/500/);
    await expect(fetchMcpRegistry(stub([{ nope: 1 }]).fetch)).rejects.toThrow(/shape/);
  });
});

describe("loadSeeds", () => {
  it("returns exactly the three starter repos", () => {
    expect(loadSeeds()).toEqual(["harnessprotocol/harness-kit", "anthropics/claude-plugins-official", "anthropics/skills"]);
  });
});

describe("REPO_RE", () => {
  it("accepts owner/repo and rejects dot names and .git suffixes", () => {
    for (const ok of ["o/r", "o-1/r.js", "o/.github", "o/r_x-y.z"]) expect(REPO_RE.test(ok), ok).toBe(true);
    for (const bad of ["o/.", "o/..", "o/r.git", "o/r.GIT", "o", "o/r/x"]) expect(REPO_RE.test(bad), bad).toBe(false);
  });
});

describe("cleanText", () => {
  it("strips bidi controls and zero-width characters, keeping emoji joiners", () => {
    expect(cleanText("a\u202Eb\u200Bc\u2066d\u2069e\uFEFFf\u200Eg\u2060h")).toBe("abcdefgh");
    expect(cleanText("dev \u{1F469}\u200D\u{1F4BB} ok\tline\n")).toBe("dev \u{1F469}\u200D\u{1F4BB} ok\tline\n");
  });
});

describe("isValidItemId", () => {
  it("rejects bidi controls and invisible characters that cleanText strips", () => {
    expect(isValidItemId("gh:o/r/skills/\u202Etxt.exe")).toBe(false);
    for (const c of ["\u061C", "\u200B", "\u200E", "\u200F", "\u202A", "\u2060", "\u2066", "\u2069", "\uFEFF"]) {
      expect(isValidItemId(`gh:o/r/skills/a${c}b`), JSON.stringify(c)).toBe(false);
      expect(isValidItemId(`mcp:io.a/x${c}y`), JSON.stringify(c)).toBe(false);
    }
    // Checked twice in a row: a global regex would carry lastIndex over and pass the second call.
    expect(isValidItemId("gh:o/r/skills/\u202Etxt.exe")).toBe(false);
    expect(isValidItemId("gh:o/r/skills/txt.exe")).toBe(true);
    expect(isValidItemId("gh:o/r/skills/dev \u{1F469}\u200D\u{1F4BB}")).toBe(true);
  });
});
