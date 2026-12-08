import { describe, it, expect } from "vitest";
import { compile } from "../src/compile/compile.js";
import { compileMcpServers } from "../src/compile/mcp-servers.js";
import { MockFsProvider } from "./helpers/mock-fs.js";
import type { HarnessConfig } from "../src/types.js";

const YAML = `version: "1"
metadata:
  name: demo
  description: demo
plugins:
  - name: explain
    source: siracusa5/harness-kit
    description: Explain things
instructions:
  operational: |
    ## Commands
    - Test: pnpm test
mcp-servers:
  docs:
    transport: stdio
    command: uvx
    args: [docs-server]
  remote:
    transport: http
    url: https://example.test/mcp
`;

const SKILL = { "/home/user/.claude/skills/explain/SKILL.md": "---\nname: explain\ndescription: Explain\n---\n\n# Explain\n" };

function cfg(servers: HarnessConfig["mcp-servers"]): HarnessConfig {
  return { version: "1", metadata: { name: "t", description: "t" }, "mcp-servers": servers };
}

describe("compile to the AGENTS.md family", () => {
  it("compile --target zed writes AGENTS.md, .agents/skills and context_servers", async () => {
    const fs = new MockFsProvider(SKILL);
    const result = await compile(YAML, ["zed"], fs, { dryRun: true });
    const byPath = new Map(result.files.map((f) => [f.path, f]));
    expect(byPath.get("AGENTS.md")?.content).toContain("pnpm test");
    expect(byPath.has(".agents/skills/explain/SKILL.md")).toBe(true);
    const settings = JSON.parse(byPath.get(".zed/settings.json")!.content);
    expect(Object.keys(settings.context_servers)).toEqual(["docs", "remote"]);
    expect(settings.context_servers.docs.command).toBe("uvx");
  });

  it("compile --target kilo writes kilo.jsonc mcp entries preserving comments", async () => {
    const fs = new MockFsProvider({
      "/project/kilo.jsonc": '{\n  // keep this note\n  "theme": "dark",\n  "mcp": {}\n}\n',
    });
    const result = await compile(YAML, ["kilo"], fs, { dryRun: true });
    const file = result.files.find((f) => f.path === "kilo.jsonc")!;
    expect(file.action).toBe("update");
    expect(file.content).toContain("// keep this note");
    expect(file.content).toContain('"theme": "dark"');
    expect(file.content).toContain("docs");
    expect(result.files.some((f) => f.path === ".kilo/kilo.jsonc")).toBe(false);
  });

  it("compile --target qwen warns about QWEN.md and still writes skills and MCP", async () => {
    const fs = new MockFsProvider(SKILL);
    const result = await compile(YAML, ["qwen"], fs, { dryRun: true });
    expect(result.warnings).toContain("Qwen Code reads QWEN.md; set context.fileName to include AGENTS.md");
    const paths = result.files.map((f) => f.path);
    expect(paths).toContain(".agents/skills/explain/SKILL.md");
    expect(paths).toContain(".qwen/settings.json");
  });

  it("compile --target cursor (alias) writes .cursor/mcp.json", async () => {
    const { resolveSurfaceAlias } = await import("../src/surfaces/types.js");
    const target = resolveSurfaceAlias("cursor");
    const result = await compile(YAML, [target], new MockFsProvider(), { dryRun: true });
    expect(result.files.some((f) => f.path === ".cursor/mcp.json")).toBe(true);
  });

  it("each new surface writes its own project MCP store, or warns global-only", async () => {
    const expected: Record<string, string | null> = {
      "grok-cli": ".grok/config.toml",
      antigravity: ".agents/mcp_config.json",
      zed: ".zed/settings.json",
      cline: null,
      goose: null,
      kilo: "kilo.jsonc",
      kiro: ".kiro/settings/mcp.json",
      qwen: ".qwen/settings.json",
      amp: ".amp/settings.json",
    };
    for (const [surface, path] of Object.entries(expected)) {
      const { files, warnings } = await compileMcpServers(
        cfg({ docs: { transport: "stdio", command: "uvx", args: ["x"] } }),
        [surface as never],
        new MockFsProvider(),
      );
      if (path === null) {
        expect(files, surface).toHaveLength(0);
        expect(warnings.join("\n"), surface).toMatch(/global-only/);
      } else {
        expect(files.map((f) => f.path), surface).toEqual([path]);
      }
    }
  });
});

describe("compile MCP through each surface's dialect", () => {
  it("writes gemini http as httpUrl and sse as url, not a Claude-shaped entry", async () => {
    const { files } = await compileMcpServers(
      cfg({
        web: { transport: "http", url: "https://a.test/mcp" },
        stream: { transport: "sse", url: "https://b.test/sse" },
      }),
      ["gemini"],
      new MockFsProvider(),
    );
    const doc = JSON.parse(files[0]!.content);
    expect(doc.mcpServers.web).toEqual({ httpUrl: "https://a.test/mcp" });
    expect(doc.mcpServers.stream).toEqual({ url: "https://b.test/sse" });
    expect(doc.mcpServers.web.type).toBeUndefined();
  });

  it("keeps user fields (oauth, tools, autoApprove) on a server it rewrites", async () => {
    const fs = new MockFsProvider({
      "/project/.mcp.json": JSON.stringify({
        mcpServers: {
          docs: { type: "stdio", command: "old", oauth: { clientId: "abc" }, autoApprove: ["read"], tools: { include: ["a"] } },
        },
      }),
    });
    const { files } = await compileMcpServers(
      cfg({ docs: { transport: "stdio", command: "uvx", args: ["new"] } }),
      ["claude-code"],
      fs,
    );
    const entry = JSON.parse(files[0]!.content).mcpServers.docs;
    expect(entry.command).toBe("uvx");
    expect(entry.args).toEqual(["new"]);
    expect(entry.oauth).toEqual({ clientId: "abc" });
    expect(entry.autoApprove).toEqual(["read"]);
    expect(entry.tools).toEqual({ include: ["a"] });
  });

  it("turns an unsupported transport into a warning for that server only", async () => {
    const { files, warnings } = await compileMcpServers(
      cfg({
        sock: { transport: "ws", url: "wss://c.test" },
        docs: { transport: "stdio", command: "uvx" },
      }),
      ["gemini"],
      new MockFsProvider(),
    );
    expect(warnings.join("\n")).toMatch(/'sock'.*does not support ws/);
    expect(Object.keys(JSON.parse(files[0]!.content).mcpServers)).toEqual(["docs"]);
  });

  it("turns ${NAME} on a harness that expands none into a warning, not a throw", async () => {
    const { files, warnings } = await compileMcpServers(
      cfg({
        keyed: { transport: "stdio", command: "uvx", env: { TOKEN: "${TOKEN}" } },
        plain: { transport: "stdio", command: "uvx" },
      }),
      ["zed", "antigravity"],
      new MockFsProvider(),
    );
    expect(files.map((f) => f.path).sort()).toEqual([".agents/mcp_config.json", ".zed/settings.json"]);
    for (const file of files) {
      const servers = JSON.parse(file.content);
      const map = servers.context_servers ?? servers.mcpServers;
      expect(Object.keys(map)).toEqual(["plain"]);
    }
    expect(warnings.filter((w) => /skipped MCP server 'keyed'/.test(w))).toHaveLength(2);
  });

  it("still refuses the <secret> placeholder before writing anything", async () => {
    await expect(
      compileMcpServers(
        cfg({ s: { transport: "stdio", command: "x", env: { K: "<secret>" } } }),
        ["zed"],
        new MockFsProvider(),
      ),
    ).rejects.toThrow(/placeholder/);
  });
});

describe("compile platform, fingerprint and shared MCP files", () => {
  const MCP_YAML = `version: "1"
metadata:
  name: demo
  description: demo
mcp-servers:
  docs:
    transport: stdio
    command: uvx
  live:
    transport: ws
    url: wss://example.test/ws
`;
  const SETTINGS_ON = JSON.stringify({ "chat.mcp.workspaceRootConfig.enabled": true });
  const LINUX_SETTINGS = "/home/user/.config/Code/User/settings.json";
  const MAC_SETTINGS = "/home/user/Library/Application Support/Code/User/settings.json";

  it("reads Copilot's gate at the injected platform's settings path", async () => {
    const fs = new MockFsProvider({ [LINUX_SETTINGS]: SETTINGS_ON });
    const linux = await compile(MCP_YAML, ["copilot-vscode"], fs, { dryRun: true, platform: "linux" });
    expect(linux.files.map((f) => f.path)).toContain(".mcp.json");
    const darwin = await compile(MCP_YAML, ["copilot-vscode"], fs, { dryRun: true, platform: "darwin" });
    expect(darwin.files.map((f) => f.path)).toContain(".vscode/mcp.json");
    const unknown = await compile(MCP_YAML, ["copilot-vscode"], fs, { dryRun: true });
    expect(unknown.files.map((f) => f.path)).toContain(".vscode/mcp.json");
  });

  it("recompiles when the setting moves Copilot's MCP target", async () => {
    const fs = new MockFsProvider({ [LINUX_SETTINGS]: JSON.stringify({}) });
    const first = await compile(MCP_YAML, ["copilot-vscode"], fs, { platform: "linux" });
    expect(first.upToDate).toBe(false);
    const again = await compile(MCP_YAML, ["copilot-vscode"], fs, { platform: "linux" });
    expect(again.upToDate).toBe(true);
    await fs.writeFile(LINUX_SETTINGS, SETTINGS_ON);
    const moved = await compile(MCP_YAML, ["copilot-vscode"], fs, { platform: "linux" });
    expect(moved.upToDate).toBe(false);
    expect(moved.files.map((f) => f.path)).toContain(".mcp.json");
  });

  it("emits one .mcp.json holding both surfaces' entries when two surfaces share it", async () => {
    const fs = new MockFsProvider({ [MAC_SETTINGS]: SETTINGS_ON });
    const result = await compile(MCP_YAML, ["claude-code", "copilot-vscode"], fs, { dryRun: true, platform: "darwin" });
    const shared = result.files.filter((f) => f.path === ".mcp.json" && f.slot === "mcp-servers");
    expect(shared).toHaveLength(1);
    const servers = JSON.parse(shared[0]!.content).mcpServers;
    // claude-code takes the ws server, copilot refuses it; both take docs.
    expect(Object.keys(servers).sort()).toEqual(["docs", "live"]);
    expect(shared[0]!.action).toBe("create");
    expect(result.warnings.join("\n")).toMatch(/GitHub Copilot.*'live'/);
  });
});
