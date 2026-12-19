import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOPICS, topicTags, topicsSql } from "../src/topics.js";
import { mcpInstall, pluginInstall, readInstall } from "../src/install.js";
import { MemoryIndexRepository } from "../src/memory.js";

// The newest migration that defines the tags column. Point this at the next one when TOPICS changes.
const MIGRATION = "../migrations/008_topics_git.sql";
const migration = readFileSync(fileURLToPath(new URL(MIGRATION, import.meta.url)), "utf8");

describe("topic tags", () => {
  it("the migration's generated column is exactly topicsSql()", () => {
    expect(migration).toContain(topicsSql());
  });

  it("tag names are unique, lowercase and safe inside a SQL string", () => {
    const tags = TOPICS.map((t) => t.tag);
    expect(new Set(tags).size).toBe(tags.length);
    for (const t of TOPICS) {
      expect(t.tag).toMatch(/^[a-z][a-z-]*$/);
      for (const w of t.words) expect(w).toMatch(/^[a-z0-9][a-z0-9 ./-]*[a-z0-9]$/);
    }
  });

  it("matches whole words only, in TOPICS order", () => {
    expect(topicTags("pdf-tests", "Browser automation with Playwright")).toEqual(["testing", "browser"]);
    expect(topicTags("contest", "latest attestation")).toEqual([]);
    expect(topicTags("x", "Next.js app router")).toEqual(["frontend"]);
    expect(topicTags("my_test_tool", "")).toEqual([]);
    expect(topicTags("deploy", "CI/CD on GCP")).toEqual(["devops"]);
    // "github" alone is not a git topic: most items name GitHub only as where they live.
    expect(topicTags("x", "Fetches issues from GitHub")).toEqual([]);
    expect(topicTags("x", "Writes commit messages")).toEqual(["git"]);
  });

  it("memory search filters by tag and never takes tags from the caller", async () => {
    const repo = new MemoryIndexRepository();
    const base = { kind: "skill" as const, description: "", sources: [], firstSeen: "2026-12-01T00:00:00.000Z", status: "active" as const };
    await repo.upsertItem({ ...base, id: "gh:a/b", name: "jest helper", tags: ["payments"] });
    expect((await repo.getItem("gh:a/b"))!.tags).toEqual(["testing"]);
    expect((await repo.searchItems({ tag: "payments", limit: 10, offset: 0 })).total).toBe(0);
    expect((await repo.searchItems({ tag: "testing", limit: 10, offset: 0 })).total).toBe(1);
  });
});

describe("install facts", () => {
  it("plugin install needs a safe repo, marketplace name and plugin name", () => {
    expect(pluginInstall("o/m", "mk", "p")).toEqual({ kind: "plugin", marketplaceRepo: "o/m", marketplaceName: "mk", plugin: "p" });
    expect(pluginInstall("o/m", "m k", "p")).toBeUndefined();
    expect(pluginInstall("o/m", "mk", "-p")).toBeUndefined();
    expect(pluginInstall("o/m$(id)", "mk", "p")).toBeUndefined();
    expect(pluginInstall("o/.m", "mk", "p")).toBeUndefined();
  });

  it("MCP install keeps only https remotes and npm/PyPI stdio packages with safe values", () => {
    expect(mcpInstall([{ type: "sse", url: "https://a.io/x?token=1" }], [])).toBeUndefined();
    expect(mcpInstall([{ type: "websocket", url: "https://a.io/" }], [])).toBeUndefined();
    expect(mcpInstall([], [{ registryType: "npm", identifier: "a && id" }])).toBeUndefined();
    expect(mcpInstall([], [{ registryType: "npm", identifier: "a", transport: { type: "streamable-http" } }])).toBeUndefined();
    expect(mcpInstall([], [{ registryType: "pypi", identifier: "a", environmentVariables: [{ name: "a-b" }] }])).toBeUndefined();
    expect(mcpInstall([], [{ registryType: "pypi", identifier: "srv", version: "1.2; id" }])).toEqual({
      kind: "mcp",
      remotes: [],
      packages: [{ registryType: "pypi", identifier: "srv", unpinned: true, env: [] }],
    });
  });

  it("readInstall round-trips what the crawler stores and rejects tampered values", () => {
    const mcp = mcpInstall(
      [{ type: "streamable-http", url: "https://a.io/mcp", headers: [{}] }],
      [{ registryType: "npm", identifier: "@a/b", environmentVariables: [{ name: "K", isRequired: true }] }],
    )!;
    expect(readInstall(JSON.parse(JSON.stringify(mcp)))).toEqual(mcp);
    expect(readInstall({ ...mcp, remotes: [{ type: "sse", url: "https://a.io/`id`", headers: false }] })).toBeUndefined();
    expect(readInstall({ kind: "plugin", marketplaceRepo: "o/m", marketplaceName: "mk", plugin: "p" })).toBeDefined();
    expect(readInstall({ kind: "other" })).toBeUndefined();
    expect(readInstall(null)).toBeUndefined();
  });
});
