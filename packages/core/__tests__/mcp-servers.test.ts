import { describe, it, expect } from "vitest";
import { compileMcpServers } from "../src/compile/mcp-servers.js";
import { MockFsProvider } from "./helpers/mock-fs.js";
import type { HarnessConfig } from "../src/types.js";

function makeConfig(servers: HarnessConfig["mcp-servers"] = {}): HarnessConfig {
  return {
    version: "1",
    metadata: { name: "test", description: "test" },
    "mcp-servers": servers,
  };
}

describe("compileMcpServers placeholder guard", () => {
  it("refuses a literal <secret> env value, naming the server and key", async () => {
    const config = makeConfig({
      github: { transport: "stdio", command: "npx", env: { GITHUB_TOKEN: "<secret>" } },
    });
    await expect(compileMcpServers(config, ["claude-code"], new MockFsProvider())).rejects.toThrow(
      /'github'.*env\.GITHUB_TOKEN/,
    );
  });

  it("refuses a <secret> header value, and passes ${NAME} references through verbatim", async () => {
    const bad = makeConfig({
      api: { transport: "http", url: "https://x.test/mcp", headers: { Authorization: "Bearer <secret>" } },
    });
    await expect(compileMcpServers(bad, ["claude-code"], new MockFsProvider())).rejects.toThrow(
      /'api'.*headers\.Authorization/,
    );
    const good = makeConfig({
      github: { transport: "stdio", command: "npx", env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } },
    });
    const { files } = await compileMcpServers(good, ["claude-code"], new MockFsProvider());
    expect(JSON.parse(files[0]!.content).mcpServers.github.env.GITHUB_TOKEN).toBe("${GITHUB_TOKEN}");
  });
});

describe("compileMcpServers", () => {
  it("creates MCP JSON files for each target", async () => {
    const fs = new MockFsProvider();
    const config = makeConfig({
      postgres: {
        transport: "stdio",
        command: "uvx",
        args: ["mcp-server-postgres"],
      },
    });

    const { files } = await compileMcpServers(config, ["claude-code", "grok-build"], fs);
    expect(files).toHaveLength(2);

    const cc = files.find((f) => f.platform === "claude-code");
    expect(cc!.path).toBe(".mcp.json");
    const parsed = JSON.parse(cc!.content);
    expect(parsed.mcpServers.postgres.type).toBe("stdio");
    expect(parsed.mcpServers.postgres.command).toBe("uvx");
  });

  it("translates transport to type", async () => {
    const fs = new MockFsProvider();
    const config = makeConfig({
      api: {
        transport: "sse",
        url: "https://example.com/mcp",
      },
    });

    const { files } = await compileMcpServers(config, ["claude-code"], fs);
    const parsed = JSON.parse(files[0].content);
    expect(parsed.mcpServers.api.type).toBe("sse");
    expect(parsed.mcpServers.api.url).toBe("https://example.com/mcp");
  });

  it("merges with existing MCP config", async () => {
    const existing = JSON.stringify({
      mcpServers: {
        existing: { type: "stdio", command: "existing-cmd" },
      },
    });

    const fs = new MockFsProvider({
      "/project/.mcp.json": existing,
    });

    const config = makeConfig({
      newserver: { transport: "stdio", command: "new-cmd" },
    });

    const { files } = await compileMcpServers(config, ["claude-code"], fs);
    const parsed = JSON.parse(files[0].content);
    expect(parsed.mcpServers.existing.command).toBe("existing-cmd");
    expect(parsed.mcpServers.newserver.command).toBe("new-cmd");
  });

  it("warns on name collision and applies the reconciled definition", async () => {
    const existing = JSON.stringify({
      mcpServers: {
        postgres: { type: "stdio", command: "old-postgres" },
      },
    });

    const fs = new MockFsProvider({
      "/project/.mcp.json": existing,
    });

    const config = makeConfig({
      postgres: { transport: "stdio", command: "new-postgres" },
    });

    const { files, warnings } = await compileMcpServers(config, ["claude-code"], fs);
    const parsed = JSON.parse(files[0].content);
    expect(parsed.mcpServers.postgres.command).toBe("new-postgres");
    // Warning emitted
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("postgres");
    expect(warnings[0]).toContain("will replace it");
  });

  it("returns empty files when no mcp-servers", async () => {
    const fs = new MockFsProvider();
    const config: HarnessConfig = {
      version: "1",
      metadata: { name: "test", description: "test" },
    };

    const { files } = await compileMcpServers(config, ["claude-code"], fs);
    expect(files).toHaveLength(0);
  });
});
