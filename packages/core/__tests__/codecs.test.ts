import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readCodexMcp } from "../src/codecs/toml-codex.js";
import { readOpenCodeMcpConfig } from "../src/codecs/json-opencode.js";
import { readStore } from "../src/observe/read-store.js";
import { getSurface } from "../src/surfaces/registry.js";
import { loadFixtureProject } from "./helpers/load-fixture-tree.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "..", "fixtures", "observe");
const HOME = "/home/user";

function fixture(...segments: string[]): string {
  return readFileSync(resolve(FIXTURES_DIR, ...segments), "utf-8");
}

describe("toml-codex codec: readCodexMcp", () => {
  it("parses [mcp_servers.NAME] tables: stdio + url entries, malformed entry skipped with reason", () => {
    const result = readCodexMcp(fixture("codex", ".codex", "config.toml"));

    expect(result.entries.map((e) => e.name).sort()).toEqual(["docs", "linear"]);

    // env_vars is accepted as a spelling of env.
    const docs = result.entries.find((e) => e.name === "docs")!;
    expect(docs.value).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-y", "docs-mcp-server"],
      env: { DOCS_API_KEY: "sk-FAKE-codex-docs" },
    });

    // bearer_token_env_var is the portable Authorization header.
    const linear = result.entries.find((e) => e.name === "linear")!;
    expect(linear.value).toEqual({
      transport: "http",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer ${LINEAR_TOKEN}" },
    });

    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'broken'");
    expect(result.skipped[0].reason).toMatch(/command|url/);
  });

  it("reads env_vars names and header fields as portable references", () => {
    const result = readCodexMcp(`[mcp_servers.gh]
command = "gh-mcp"
env = { HOST = "ghe.test" }
env_vars = ["GH_TOKEN", { name = "GH_ORG", source = "local" }]

[mcp_servers.web]
url = "https://x.test/mcp"
http_headers = { X-Region = "eu" }
env_http_headers = { X-Key = "WEB_KEY" }
`);
    expect(result.skipped).toEqual([]);
    expect(result.entries.map((e) => e.value)).toEqual([
      {
        transport: "stdio",
        command: "gh-mcp",
        env: { HOST: "ghe.test", GH_TOKEN: "${GH_TOKEN}", GH_ORG: "${GH_ORG}" },
      },
      { transport: "http", url: "https://x.test/mcp", headers: { "X-Region": "eu", "X-Key": "${WEB_KEY}" } },
    ]);
  });

  it("skips env_vars and header fields it cannot read, with the reason", () => {
    const result = readCodexMcp(
      `[mcp_servers.a]\ncommand = "x"\nenv_vars = [1]\n\n[mcp_servers.b]\nurl = "https://x.test"\nhttp_headers = "no"\n`,
    );
    expect(result.entries).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual([
      expect.stringContaining("'env_vars'"),
      expect.stringContaining("'http_headers'"),
    ]);
  });

  it("accepts env as well as env_vars", () => {
    const result = readCodexMcp(
      `[mcp_servers.docs]\ncommand = "npx"\nenv = { DOCS_KEY = "sk-FAKE-env" }\n`,
    );
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].value).toEqual({
      transport: "stdio",
      command: "npx",
      env: { DOCS_KEY: "sk-FAKE-env" },
    });
  });

  it("pinned: number/boolean args entries are coerced to strings — representation, not data loss", () => {
    const result = readCodexMcp(`[mcp_servers.web]\ncommand = "npx"\nargs = ["-p", 8080]\n`);
    expect(result.skipped).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].value).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-p", "8080"],
    });
  });

  it("pinned: number/boolean env values are coerced to strings", () => {
    const result = readCodexMcp(
      `[mcp_servers.web]\ncommand = "npx"\nenv = { PORT = 8080, DEBUG = true }\n`,
    );
    expect(result.skipped).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].value).toEqual({
      transport: "stdio",
      command: "npx",
      env: { PORT: "8080", DEBUG: "true" },
    });
  });

  it("pinned: an args that is not an array skips the whole entry with a reason naming args", () => {
    const result = readCodexMcp(`[mcp_servers.web]\ncommand = "npx"\nargs = "not-an-array"\n`);
    expect(result.entries).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'web'");
    expect(result.skipped[0].reason).toContain("'args'");
  });

  it("a structurally junk args element (nested array) skips the whole entry with a reason naming args", () => {
    const result = readCodexMcp(`[mcp_servers.web]\ncommand = "npx"\nargs = [["nested"]]\n`);
    expect(result.entries).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'args'");
  });

  it("an env value that is a table skips the whole entry with a reason naming the field", () => {
    const result = readCodexMcp(
      `[mcp_servers.web]\ncommand = "npx"\n\n[mcp_servers.web.env_vars]\nGOOD = "a"\n\n[mcp_servers.web.env_vars.BAD]\nnested = "b"\n`,
    );
    expect(result.entries).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'env_vars'");
    expect(result.skipped[0].reason).toContain("'BAD'");
  });

  it("skips non-table junk under mcp_servers with a reason, keeping valid siblings", () => {
    const result = readCodexMcp(
      `[mcp_servers]\njunk = "just a string"\n\n[mcp_servers.ok]\ncommand = "npx"\n`,
    );
    expect(result.entries.map((e) => e.name)).toEqual(["ok"]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'junk'");
  });

  it("degrades a whole-file TOML parse failure to a single skipped with the parse error, empty entries — never throws", () => {
    const result = readCodexMcp(fixture("codex", ".codex", "broken.toml"));
    expect(result.entries).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toMatch(/TOML/);
  });

  it("a config.toml with no mcp_servers table is not-configured: empty, no skipped", () => {
    const result = readCodexMcp(`model = "gpt-5-codex"\n`);
    expect(result.entries).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});

describe("toml-codex via readStore", () => {
  it("dispatches the codex store to the codec and stamps provenance", async () => {
    const fs = loadFixtureProject(resolve(FIXTURES_DIR, "codex"), HOME, HOME);
    const configStore = getSurface("codex").stores.find(
      (s) => s.kind === "mcp-server" && s.scope === "user",
    )!;
    const path = `${HOME}/.codex/config.toml`;

    const result = await readStore(fs, configStore, path);

    expect(result.entries).toHaveLength(2);
    for (const entry of result.entries) {
      expect(entry.kind).toBe("mcp-server");
      expect(entry.provenance).toEqual({ file: path, formatId: "toml-codex" });
    }
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].file).toBe(path);
  });
});

describe("json-opencode codec: readOpenCodeMcpConfig", () => {
  it("maps local and remote entries to MCP values; unknown types are skipped with reason", () => {
    const result = readOpenCodeMcpConfig(fixture("opencode", "opencode.json"));

    expect(result.entries.map((e) => e.name).sort()).toEqual(["context7", "linear", "scratch"]);

    const context7 = result.entries.find((e) => e.name === "context7")!;
    expect(context7.value).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
      env: { CONTEXT7_API_KEY: "sk-FAKE-context7" },
    });

    const linear = result.entries.find((e) => e.name === "linear")!;
    expect(linear.value).toEqual({ transport: "http", url: "https://mcp.linear.app/sse" });

    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain("'mystery'");
  });

  it("pinned: a disabled server (enabled: false) is included, flagged enabled: false on the value — observation reports what is on disk", () => {
    const result = readOpenCodeMcpConfig(fixture("opencode", "opencode.json"));

    const scratch = result.entries.find((e) => e.name === "scratch")!;
    expect(scratch.value).toEqual({
      transport: "stdio",
      command: "deno",
      args: ["run", "server.ts"],
      enabled: false,
    });

    // Enabled servers carry no flag — absence means active.
    const context7 = result.entries.find((e) => e.name === "context7")!;
    expect("enabled" in (context7.value as Record<string, unknown>)).toBe(false);
  });

  it("degrades malformed JSON to a single skipped, empty entries", () => {
    const result = readOpenCodeMcpConfig("{ nope");
    expect(result.entries).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toMatch(/JSON/);
  });

  it("a config with no mcp key is not-configured: empty, no skipped", () => {
    const result = readOpenCodeMcpConfig(JSON.stringify({ theme: "dark" }));
    expect(result.entries).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});

describe("json-opencode via readStore", () => {
  it("dispatches the opencode store to the codec and stamps provenance", async () => {
    const fs = loadFixtureProject(resolve(FIXTURES_DIR, "opencode"), HOME, HOME);
    const configStore = getSurface("opencode").stores.find(
      (s) => s.kind === "mcp-server" && s.scope === "project",
    )!;
    const path = `${HOME}/opencode.json`;

    const result = await readStore(fs, configStore, path);

    expect(result.entries).toHaveLength(3);
    for (const entry of result.entries) {
      expect(entry.kind).toBe("mcp-server");
      expect(entry.provenance).toEqual({ file: path, formatId: "json-opencode" });
    }
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].file).toBe(path);
  });
});
