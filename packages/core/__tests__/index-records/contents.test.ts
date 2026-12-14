import { describe, expect, it } from "vitest";
import { pluginContents } from "../../src/index-records/contents.js";

const files = (entries: Record<string, unknown>) =>
  Object.entries(entries).map(([path, value]) => ({
    path,
    bytes: new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)),
  }));
const contents = (entries: Record<string, unknown>) => pluginContents(files(entries));

const PLUGIN = ".claude-plugin/plugin.json";
const NONE = { skills: 0, commands: 0, agents: 0, hooks: 0, mods: 0, mcpServers: 0 };
const hook = (n: number) => [{ matcher: "*", hooks: Array.from({ length: n }, () => ({ type: "command", command: "x" })) }];

describe("default locations (F-1, F-2)", () => {
  it("counts every type", () => {
    expect(
      contents({
        [PLUGIN]: {},
        "skills/a/SKILL.md": "a",
        "skills/b/SKILL.md": "b",
        "commands/c.md": "c",
        "commands/sub/d.md": "d",
        "agents/e.md": "e",
        "hooks/hooks.json": { modules: ["./register.ts"], hooks: { Stop: hook(2), PreToolUse: hook(1) } },
        ".mcp.json": { mcpServers: { one: {}, two: {} } },
      }),
    ).toEqual({ skills: 2, commands: 2, agents: 1, hooks: 3, mods: 1, mcpServers: 2 });
  });

  it("is zero everywhere for a plugin with only a readme", () => {
    expect(contents({ [PLUGIN]: {}, "README.md": "hi" })).toEqual(NONE);
  });

  it("F-16: works without a plugin.json", () => {
    expect(contents({ "agents/a.md": "a", "commands/b.md": "b" })).toEqual({ ...NONE, agents: 1, commands: 1 });
  });

  it("counts a root SKILL.md only when there is no skills folder or key", () => {
    expect(contents({ "SKILL.md": "a" }).skills).toBe(1);
    expect(contents({ "SKILL.md": "a", "skills/b/SKILL.md": "b" }).skills).toBe(1);
  });

  it("reads .mcp.json without a wrapper", () => {
    expect(contents({ ".mcp.json": { db: { command: "x" } } }).mcpServers).toBe(1);
  });

  it("separates a mod with no hooks from hooks with no mod", () => {
    expect(contents({ "hooks/hooks.json": { modules: ["./a.ts"] } })).toMatchObject({ mods: 1, hooks: 0 });
    expect(contents({ "hooks/hooks.json": { hooks: { Stop: hook(1) } } })).toMatchObject({ mods: 0, hooks: 1 });
  });
});

describe("manifest keys (F-2)", () => {
  it("replaces the default folder for commands and agents", () => {
    const found = contents({
      [PLUGIN]: { commands: "./extra", agents: ["./team/a.md"] },
      "extra/one.md": "1",
      "commands/ignored.md": "x",
      "team/a.md": "a",
      "agents/ignored.md": "x",
    });
    expect([found.commands, found.agents]).toEqual([1, 1]);
  });

  it("counts a command map", () => {
    expect(contents({ [PLUGIN]: { commands: { a: { content: "x" }, b: { source: "./b.md" } } } }).commands).toBe(2);
  });

  it("adds skills and merges hooks and servers, once each", () => {
    const found = contents({
      [PLUGIN]: {
        skills: ["./more", "./hooks-free"],
        hooks: ["./hooks/hooks.json", "./other.json", { Stop: hook(1) }],
        mcpServers: ["./servers.json", { one: {}, three: {} }, "./pack.mcpb"],
      },
      "skills/a/SKILL.md": "a",
      "more/b/SKILL.md": "b",
      "hooks-free/SKILL.md": "c",
      "hooks/hooks.json": { hooks: { Stop: hook(1) } },
      "other.json": { modules: ["./m.ts"], hooks: { Stop: hook(1) } },
      ".mcp.json": { mcpServers: { one: {} } },
      "servers.json": { mcpServers: { two: {} } },
    });
    expect(found).toMatchObject({ skills: 3, hooks: 3, mods: 1, mcpServers: 4 });
  });
});

describe("unreadable and hostile input (F-3, F-4)", () => {
  it("is unknown everywhere for a broken plugin.json", () => {
    expect(contents({ [PLUGIN]: "{" })).toEqual({ skills: null, commands: null, agents: null, hooks: null, mods: null, mcpServers: null });
  });

  it("keeps what it did find beside a broken plugin.json", () => {
    expect(contents({ [PLUGIN]: "[]", "agents/a.md": "a" })).toMatchObject({ agents: 1, commands: null });
  });

  it("is unknown for a broken hooks or server file", () => {
    expect(contents({ "hooks/hooks.json": "nope", ".mcp.json": "nope" })).toMatchObject({ hooks: null, mods: null, mcpServers: null, commands: 0 });
  });

  it("is unknown for a declared path that is missing or leaves the folder", () => {
    for (const path of ["./missing", "../other", "/etc", "a\\b", 7]) {
      const found = contents({ [PLUGIN]: { commands: path, agents: path, skills: path, hooks: path, mcpServers: path } });
      expect([found.commands, found.agents, found.skills, found.hooks, found.mcpServers], String(path)).toEqual([null, null, null, null, null]);
    }
  });

  it("stops reading past the declared-entry limit and says unknown", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `./none-${i}`);
    expect(contents({ [PLUGIN]: { commands: many } }).commands).toBeNull();
  });
});
