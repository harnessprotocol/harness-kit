// Data corrections to vendor docs as of 2026-12-07. Each `it` names the exact
// path it pins; the vendor URLs live on the descriptors (see `docs`).
import { describe, expect, it } from "vitest";
import { getSurface } from "../src/surfaces/registry.js";
import type { ConfigStore, SurfaceDescriptor } from "../src/surfaces/types.js";
import { toDialect, fromDialect } from "../src/surfaces/mcp-dialects.js";
import { resolveWriteStore } from "../src/write/write-store.js";
import { homeWriteScope } from "../src/surfaces/write-scope.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

function find(
  surface: SurfaceDescriptor,
  kind: ConfigStore["kind"],
  scope: ConfigStore["scope"],
  path: string,
): ConfigStore | undefined {
  return surface.stores.find((s) => s.kind === kind && s.scope === scope && s.path === path);
}

const VERIFIED = "2026-12-07";

describe("registry corrections (2026-12-07)", () => {
  it("pi: user MCP is ~/.pi/agent/mcp.json", () => {
    const s = find(getSurface("pi"), "mcp-server", "user", ".pi/agent/mcp.json");
    expect(s).toBeDefined();
    expect(s!.formatId).toBe("mcp-config");
    expect(s!.mcp!.root).toEqual(["mcpServers"]);
    expect(s!.mcp!.supports).toEqual(["stdio", "http"]);
    expect(s!.mcp!.envRef).toBe("plain");
  });

  it("pi: project MCP is .pi/mcp.json and is trust-gated", () => {
    const s = find(getSurface("pi"), "mcp-server", "project", ".pi/mcp.json");
    expect(s).toBeDefined();
    expect(s!.trustGated).toBe(true);
  });

  it("pi: mcp-server is no longer notApplicable (plugin stays)", () => {
    const pi = getSurface("pi");
    expect(pi.notApplicable).not.toContain("mcp-server");
    expect(pi.notApplicable).toContain("plugin");
  });

  it("pi: rejects SSE (stdio + http only)", () => {
    const d = find(getSurface("pi"), "mcp-server", "user", ".pi/agent/mcp.json")!.mcp!;
    expect(() => toDialect({ transport: "sse", url: "https://x/sse" }, d, undefined, "pi")).toThrow(/does not support sse/);
    expect(toDialect({ transport: "http", url: "https://x/mcp" }, d)).toEqual({ url: "https://x/mcp" });
  });

  it("pi: skills in .agents/skills and ~/.agents/skills", () => {
    const pi = getSurface("pi");
    expect(find(pi, "skill", "project", ".agents/skills")).toBeDefined();
    expect(find(pi, "skill", "user", ".agents/skills")).toBeDefined();
  });

  it("gemini: label is 'Gemini CLI (legacy)'", () => {
    expect(getSurface("gemini").label).toBe("Gemini CLI (legacy)");
  });

  it("gemini: user MCP is ~/.gemini/settings.json with httpUrl for http and url for sse", () => {
    const s = find(getSurface("gemini"), "mcp-server", "user", ".gemini/settings.json");
    expect(s).toBeDefined();
    expect(s!.formatId).toBe("mcp-config");
    expect(s!.mcp!.urlField).toBe("httpUrl");
    expect(s!.mcp!.sseUrlField).toBe("url");
    expect(toDialect({ transport: "http", url: "https://x/mcp" }, s!.mcp!)).toEqual({ httpUrl: "https://x/mcp" });
    expect(toDialect({ transport: "sse", url: "https://x/sse" }, s!.mcp!)).toEqual({ url: "https://x/sse" });
    expect(fromDialect({ url: "https://x/sse" }, s!.mcp!)).toEqual({ transport: "sse", url: "https://x/sse" });
  });

  it("gemini: project MCP .gemini/settings.json uses the same dialect", () => {
    const s = find(getSurface("gemini"), "mcp-server", "project", ".gemini/settings.json");
    expect(s!.mcp!.urlField).toBe("httpUrl");
  });

  it("gemini: skills in .agents/skills", () => {
    expect(find(getSurface("gemini"), "skill", "project", ".agents/skills")).toBeDefined();
  });

  it("claude-desktop: Linux path is .config/Claude/claude_desktop_config.json", () => {
    const d = getSurface("claude-desktop");
    const mcp = d.stores.find((s) => s.kind === "mcp-server")!;
    expect(mcp.pathByPlatform?.linux).toBe(".config/Claude/claude_desktop_config.json");
    expect(d.detect[0]!.pathByPlatform?.linux).toBe(".config/Claude/claude_desktop_config.json");
  });

  it("codex: skills stay in .agents/skills (user and project)", () => {
    const codex = getSurface("codex");
    expect(find(codex, "skill", "user", ".agents/skills")).toBeDefined();
    expect(find(codex, "skill", "project", ".agents/skills")).toBeDefined();
  });

  it("codex: project .codex/config.toml is trust-gated", () => {
    const codex = getSurface("codex");
    expect(find(codex, "mcp-server", "project", ".codex/config.toml")!.trustGated).toBe(true);
    expect(find(codex, "mcp-server", "user", ".codex/config.toml")!.trustGated).toBeUndefined();
  });

  it("trust-gated project stores are exactly Codex, Copilot CLI, pi, Zed and Amp", () => {
    for (const id of ["codex", "copilot-cli", "pi", "zed", "amp"] as const) {
      const projectGated = getSurface(id).stores.filter((s) => s.scope === "project" && s.trustGated);
      expect(projectGated.length, id).toBeGreaterThan(0);
    }
    const zedUser = getSurface("zed").stores.filter((s) => s.scope === "user");
    expect(zedUser.every((s) => !s.trustGated)).toBe(true);
    const zedProject = find(getSurface("zed"), "mcp-server", "project", ".zed/settings.json");
    expect(zedProject!.trustGated).toBe(true);
    const others = [
      "claude-code", "claude-desktop", "copilot-vscode", "grok-build", "opencode", "devin", "gemini",
      "junie", "grok-cli", "antigravity", "cline", "goose", "kilo", "kiro", "qwen",
    ] as const;
    for (const id of others) {
      expect(getSurface(id).stores.some((s) => s.trustGated), id).toBe(false);
    }
  });

  it("junie: user MCP is ~/.junie/mcp/mcp.json", () => {
    const s = find(getSurface("junie"), "mcp-server", "user", ".junie/mcp/mcp.json");
    expect(s).toBeDefined();
    expect(s!.formatId).toBe("mcp-config");
  });

  it("junie: skills ~/.junie/skills and .agents/skills; instructions .junie/AGENTS.md", () => {
    const junie = getSurface("junie");
    expect(find(junie, "skill", "user", ".junie/skills")).toBeDefined();
    expect(find(junie, "skill", "project", ".agents/skills")).toBeDefined();
    expect(find(junie, "instructions", "project", ".junie/AGENTS.md")).toBeDefined();
  });

  it("grok-build: skills in .agents/skills and ~/.agents/skills", () => {
    const g = getSurface("grok-build");
    expect(find(g, "skill", "project", ".agents/skills")).toBeDefined();
    expect(find(g, "skill", "user", ".agents/skills")).toBeDefined();
  });

  it("grok-build: user rules directory is ~/.cursor/rules", () => {
    const s = find(getSurface("grok-build"), "instructions", "user", ".cursor/rules");
    expect(s).toBeDefined();
    expect(s!.shape?.directory).toBe(true);
  });

  it("grok-build: app bundles and binaries", () => {
    const g = getSurface("grok-build");
    expect(g.appBundles).toEqual(["Grok Build.app", "Cursor.app"]);
    expect(g.requiredBinary).toEqual(["grok-build", "cursor"]);
  });

  it("devin: user MCP writes go to ~/.config/devin/mcp_config.json", async () => {
    const devin = getSurface("devin");
    const s = find(devin, "mcp-server", "user", ".config/devin/mcp_config.json");
    expect(s).toBeDefined();
    expect(s!.formatId).toBe("mcp-config");
    expect(s!.mcp!.root).toEqual(["mcpServers"]);
    expect(s!.mcp!.transport).toMatchObject({ field: "transport", values: { http: "http", sse: "sse" } });
    expect(s!.mcp!.urlField).toBe("url");
    expect(s!.mcp!.altUrlFields).toEqual(["serverUrl"]);
    expect(s!.mcp!.envRef).toBe("vscode");
    const target = await resolveWriteStore(devin, "mcp-server", "user", new MockFsProvider(), "/home/user");
    expect(target!.path).toBe(".config/devin/mcp_config.json");
  });

  it("devin: ~/.codeium/windsurf/mcp_config.json is read-only", () => {
    const s = find(getSurface("devin"), "mcp-server", "user", ".codeium/windsurf/mcp_config.json");
    expect(s).toBeDefined();
    expect(s!.writable).toBe(false);
  });

  it("devin: the codeium file never enters the home write scope", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const scope = homeWriteScope(platform);
      expect([...scope.files].some((p) => p.includes(".codeium"))).toBe(false);
      expect(scope.directories.some((p) => p.includes(".codeium"))).toBe(false);
    }
    expect(homeWriteScope("darwin").files.has(".config/devin/mcp_config.json")).toBe(true);
  });

  it("devin: project MCP is .devin/mcp_config.json", () => {
    expect(find(getSurface("devin"), "mcp-server", "project", ".devin/mcp_config.json")).toBeDefined();
  });

  it("devin: reads legacy serverUrl and writes url + transport", () => {
    const d = find(getSurface("devin"), "mcp-server", "user", ".config/devin/mcp_config.json")!.mcp!;
    expect(fromDialect({ serverUrl: "https://x/mcp" }, d)).toEqual({ transport: "http", url: "https://x/mcp" });
    expect(toDialect({ transport: "sse", url: "https://x/sse" }, d)).toEqual({ transport: "sse", url: "https://x/sse" });
    // stdio has no transport field
    expect(toDialect({ transport: "stdio", command: "x" }, d)).toEqual({ command: "x" });
  });

  it("devin: skills in .devin/skills and ~/.config/devin/skills, rules in .devin/rules", () => {
    const devin = getSurface("devin");
    expect(find(devin, "skill", "project", ".devin/skills")).toBeDefined();
    expect(find(devin, "skill", "user", ".config/devin/skills")).toBeDefined();
    expect(find(devin, "skill", "project", ".agents/skills")).toBeDefined();
    expect(find(devin, "instructions", "project", ".devin/rules")!.shape?.directory).toBe(true);
    expect(find(devin, "instructions", "user", ".config/devin/AGENTS.md")).toBeDefined();
  });

  it("devin: one surface merging devin-desktop and devin-cli, with app bundles and binaries", () => {
    const devin = getSurface("devin");
    expect(devin.mergedClients).toEqual(["devin-desktop", "devin-cli"]);
    expect(devin.appBundles).toEqual(["Devin.app", "Windsurf.app"]);
    expect(devin.requiredBinary).toEqual(["devin", "devin-desktop"]);
  });

  it("every changed surface keeps verifiedAt 2026-12-07 and at least one docs URL", () => {
    for (const id of ["pi", "gemini", "claude-desktop", "codex", "junie", "grok-build", "devin", "opencode"] as const) {
      const s = getSurface(id);
      expect(s.verifiedAt).toBe(VERIFIED);
      expect(s.docs.length).toBeGreaterThan(0);
      for (const url of s.docs) expect(url).toMatch(/^https:\/\//);
    }
  });
});

describe("Gemini CLI detection is specific to Gemini CLI's own files (final review I3)", () => {
  it("a home with only ~/.gemini/config/mcp_config.json detects Antigravity and not Gemini CLI", async () => {
    const { observeSurface } = await import("../src/observe/observe-surface.js");
    const fs = new MockFsProvider({ "/home/user/.gemini/config/mcp_config.json": "{}" }, "/project", "/home/user");
    const opts = { projectRoot: null, homeRoot: "/home/user", platform: "darwin" as const };
    expect((await observeSurface(fs, getSurface("antigravity"), opts)).detected).toBe(true);
    expect((await observeSurface(fs, getSurface("gemini"), opts)).detected).toBe(false);
  });

  it("~/.gemini/settings.json still detects Gemini CLI", async () => {
    const { observeSurface } = await import("../src/observe/observe-surface.js");
    const fs = new MockFsProvider({ "/home/user/.gemini/settings.json": "{}" }, "/project", "/home/user");
    const opts = { projectRoot: null, homeRoot: "/home/user", platform: "darwin" as const };
    expect((await observeSurface(fs, getSurface("gemini"), opts)).detected).toBe(true);
  });
});

describe("Grok Build's compile binary (final review I2)", () => {
  it("is the desktop's own shim, never the legacy cursor-agent CLI", async () => {
    const { getTarget } = await import("../src/compile/targets.js");
    expect(getTarget("grok-build").requiredBinary).toBe("grok-build");
  });
});
