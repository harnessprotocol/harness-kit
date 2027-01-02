import { describe, it, expect } from "vitest";
import { parse as parseYaml } from "yaml";
import { importFromInventory } from "../src/import/import-inventory.js";
import { buildMachineInventory } from "../src/observe/machine-inventory.js";
import { validateHarness } from "../src/schema/validate.js";
import type { ObserveOptions } from "../src/observe/observe-surface.js";
import { MockFsProvider } from "./helpers/mock-fs.js";
import { fakeSecret } from "./helpers/fake-secret.js";

const HOME = "/home/user";
const OPTS: ObserveOptions = { projectRoot: null, homeRoot: HOME, platform: "darwin" };

const CLAUDE_JSON = JSON.stringify({
  mcpServers: {
    github: {
      command: "npx",
      args: ["-y", "gh-mcp"],
      env: { GITHUB_TOKEN: fakeSecret("ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"), PORT: "5432" },
    },
    remote: { type: "http", url: "https://example.com/mcp" },
    authed: {
      type: "http",
      url: "https://authed.example.com/mcp",
      headers: { Authorization: `Bearer ${fakeSecret("ghp_", "abcdefghijklmnopqrstuvwxyz0123456789")}`, "X-Region": "us" },
    },
  },
});
const SETTINGS = JSON.stringify({
  permissions: { allow: ["Bash(git status)"], deny: ["Read(.env)"], additionalDirectories: ["/work"] },
});
// The retired location: Claude Code no longer reads it, so the grid does not show it.
const RETIRED_MCP = JSON.stringify({ mcpServers: { retired: { command: "old" } } });

function fs(): MockFsProvider {
  return new MockFsProvider(
    {
      [`${HOME}/.claude.json`]: CLAUDE_JSON,
      [`${HOME}/.claude/settings.json`]: SETTINGS,
      [`${HOME}/.claude/mcp.json`]: RETIRED_MCP,
    },
    HOME,
    HOME,
  );
}

describe("importFromInventory (AC-56)", () => {
  it("builds harness.yaml from the servers the grid shows", async () => {
    const result = await importFromInventory(fs(), OPTS);
    const gridServers = (await buildMachineInventory(fs(), OPTS)).rows
      .filter((r) => r.kind === "mcp-server")
      .map((r) => r.name)
      .sort();
    expect(Object.keys(result.harnessConfig["mcp-servers"] ?? {}).sort()).toEqual(gridServers);
    expect(gridServers).toEqual(["authed", "github", "remote"]);
  });

  it("leaves out a server that is turned off, and reports no gap for it", async () => {
    const entry = { command: "aside" };
    const files = new MockFsProvider(
      {
        [`${HOME}/.claude.json`]: JSON.stringify({ mcpServers: { on: { command: "on" } } }),
        [`${HOME}/.codex/config.toml`]: '[mcp_servers.flagged]\ncommand = "flagged"\nenabled = false\n',
        [`${HOME}/.harness/off/servers.json`]: JSON.stringify({
          version: 1,
          servers: [{ surface: "claude-code", file: ".claude.json", name: "aside", entry }],
        }),
      },
      HOME,
      HOME,
    );
    const { harnessConfig, inventory } = await importFromInventory(files, OPTS);
    expect(Object.keys(harnessConfig["mcp-servers"] ?? {})).toEqual(["on"]);
    expect(inventory.rows.find((row) => row.name === "aside")?.cells["claude-code"].off).toBe(true);
    expect(inventory.gaps.map((gap) => gap.row)).toEqual(["mcp-server:on"]);
  });

  it("never reads the retired ~/.claude/mcp.json", async () => {
    const result = await importFromInventory(fs(), OPTS);
    expect(result.harnessYaml).not.toContain("retired");
  });

  it("returns the same inventory the grid builds", async () => {
    const result = await importFromInventory(fs(), OPTS);
    expect(result.inventory).toEqual(await buildMachineInventory(fs(), OPTS));
  });

  it("writes secrets as ${NAME} references, never the literal <secret> placeholder", async () => {
    const { harnessConfig, harnessYaml } = await importFromInventory(fs(), OPTS);
    const servers = harnessConfig["mcp-servers"]!;
    expect(servers.github).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "gh-mcp"] });
    // An env secret references the env var of the same name.
    expect((servers.github as { env: Record<string, string> }).env).toEqual({
      GITHUB_TOKEN: "${GITHUB_TOKEN}",
      PORT: "5432",
    });
    // A header secret gets a derived name, SERVER_HEADER, upper-snake-cased. The sanitizer
    // replaces the whole header value, so a "Bearer " prefix is not recoverable here.
    expect((servers.authed as { headers: Record<string, string> }).headers).toEqual({
      Authorization: "${AUTHED_AUTHORIZATION}",
      // As in a capture, every header value becomes a variable.
      "X-Region": "${HARNESS_MCP_SERVERS_AUTHED_HEADERS_X_REGION}",
    });
    expect(servers.remote).toMatchObject({ transport: "http", url: "https://example.com/mcp" });
    expect(harnessYaml).not.toContain("ghp_");
    expect(harnessYaml).not.toContain("<secret>");
  });

  it("leaves out secrets the inventory does not recognize", async () => {
    const value = "opaque1value";
    const files = new MockFsProvider({
      [`${HOME}/.claude.json`]: JSON.stringify({ mcpServers: { db: { command: "npx", args: ["--github-token", value], env: { DB_PWD: value } },
        query: { type: "http", url: `https://a.example/mcp?api_key=${value}` },
        user: { type: "http", url: `https://me:${value}@a.example/mcp` },
      } }),
      [`${HOME}/.claude/settings.json`]: JSON.stringify({ permissions: { allow: ["Bash(ls:*)", `Bash(API_TOKEN=${value} curl:*)`] } }),
    }, HOME, HOME);
    const { harnessConfig, harnessYaml, removedSecrets } = await importFromInventory(files, OPTS);
    expect(harnessYaml).not.toContain(value);
    expect(harnessConfig.permissions).toEqual({ tools: { allow: ["Bash(ls:*)"] } });
    expect(Object.keys(harnessConfig["mcp-servers"]!)).toEqual(["db"]);
    expect(removedSecrets).toEqual([
      { path: "mcp-servers.query.url", action: "omitted" },
      { path: "mcp-servers.user.url", action: "omitted" },
      { path: "permissions.tools.allow.1", action: "omitted" },
    ]);
    expect(validateHarness(harnessConfig).valid).toBe(true);
  });

  it("carries Claude Code permissions", async () => {
    const { harnessConfig } = await importFromInventory(fs(), OPTS);
    expect(harnessConfig.permissions).toEqual({
      tools: { allow: ["Bash(git status)"], deny: ["Read(.env)"] },
      paths: { writable: ["/work"] },
    });
  });

  it("emits a schema-valid document that round-trips as YAML", async () => {
    const { harnessConfig, harnessYaml } = await importFromInventory(fs(), OPTS, undefined, {
      name: "mine",
      description: "from the machine",
    });
    expect(validateHarness(harnessConfig).valid).toBe(true);
    expect(parseYaml(harnessYaml)).toEqual(JSON.parse(JSON.stringify(harnessConfig)));
    expect(harnessConfig.metadata?.name).toBe("mine");
  });

  it("skips a disabled server rather than writing it as enabled", async () => {
    const disabled = new MockFsProvider(
      {
        [`${HOME}/.config/opencode/opencode.json`]: JSON.stringify({
          mcp: { off: { type: "local", command: ["x"], enabled: false } },
        }),
      },
      HOME,
      HOME,
    );
    const { harnessConfig } = await importFromInventory(disabled, OPTS);
    expect(harnessConfig["mcp-servers"]).toBeUndefined();
  });

  it("an empty machine yields a valid document with no sections", async () => {
    const { harnessConfig } = await importFromInventory(new MockFsProvider({}, HOME, HOME), OPTS);
    expect(harnessConfig["mcp-servers"]).toBeUndefined();
    expect(harnessConfig.permissions).toBeUndefined();
    expect(validateHarness(harnessConfig).valid).toBe(true);
  });
});
