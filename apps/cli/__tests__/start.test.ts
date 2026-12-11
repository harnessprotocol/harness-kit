import { mkdtemp, mkdir, readFile, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SURFACES } from "@harness-kit/core";
import { startCommand, differingRows, presentCount } from "../src/commands/start.js";

/**
 * `harness-kit start` (and the bare `harness-kit`): scan the tools in a temp
 * HOME, show per-tool counts and differences, preview, and write
 * ~/.harness/harness.yaml only on a yes.
 */
describe.sequential("start (first run)", () => {
  let home: string;
  let lines: string[];
  const log = (line: string) => lines.push(line);
  const out = () => lines.join("\n");
  // Detection from config files only, never the real PATH.
  const which = async () => null;
  const profile = () => join(home, ".harness", "harness.yaml");

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "harness-start-"));
    lines = [];
    vi.stubEnv("NO_COLOR", "1");
    // Claude Code and Grok Build (Cursor's config root) share "github" with a
    // different argument; only Claude Code has "postgres".
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          github: { command: "gh-mcp", args: ["--read-only"] },
          postgres: { command: "pg-mcp" },
        },
      }),
    );
    await mkdir(join(home, ".cursor"), { recursive: true });
    await writeFile(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function exists(path: string): Promise<boolean> {
    return access(path).then(
      () => true,
      () => false,
    );
  }

  it("shows each tool's resources, the gap and the difference, and writes nothing without a person to ask", async () => {
    const result = await startCommand({}, { log, home, interactive: false, surfaces: SURFACES, which });

    expect(result.outcome).toBe("preview");
    expect(await exists(profile())).toBe(false);
    expect(presentCount(result.inventory, "claude-code", "mcp-server")).toBe(2);
    expect(presentCount(result.inventory, "grok-build", "mcp-server")).toBe(1);

    const text = out();
    expect(text).toMatch(/Claude Code\s+2/);
    expect(text).toContain("mcp-server postgres");
    expect(text).toMatch(/missing in .*Grok Build/);
    expect(text).toMatch(/1 difference: same name, different settings/);
    expect(text).toContain("mcp-server github");
    // The preview summarizes what the file would hold.
    expect(text).toMatch(/2 MCP servers\s+github, postgres/);
    expect(text).toContain("harness-kit start --yes");
  });

  it("groups pairwise diffs into one entry per resource", async () => {
    const result = await startCommand({}, { log, home, interactive: false, surfaces: SURFACES, which });
    const differing = differingRows(result.inventory);
    expect(differing.map((d) => d.row)).toEqual(["mcp-server:github"]);
    expect(differing[0].surfaces).toEqual(expect.arrayContaining(["claude-code", "grok-build"]));
  });

  it("writes ~/.harness/harness.yaml after a yes at the prompt", async () => {
    const choose = vi.fn(async () => "write" as const);
    const result = await startCommand({}, { log, home, interactive: true, choose, surfaces: SURFACES, which });

    expect(choose).toHaveBeenCalledWith(`Write ${profile()}?`, true);
    expect(result.outcome).toBe("written");
    const written = await readFile(profile(), "utf8");
    expect(written).toBe(result.harnessYaml);
    expect(written).toContain("scope: personal");
    expect(written).toContain("github:");
    expect(written).toContain("postgres:");
  });

  it("shows the whole file on request, then asks again without the show choice", async () => {
    const choose = vi.fn<(m: string, canShow: boolean) => Promise<"write" | "show" | "cancel">>()
      .mockResolvedValueOnce("show")
      .mockResolvedValueOnce("write");
    const result = await startCommand({}, { log, home, interactive: true, choose, surfaces: SURFACES, which });
    expect(choose.mock.calls.map((call) => call[1])).toEqual([true, false]);
    expect(out()).toContain("mcp-servers:");
    expect(out()).toContain("command: pg-mcp");
    expect(result.outcome).toBe("written");
  });

  it("writes nothing after a no", async () => {
    const result = await startCommand({}, { log, home, interactive: true, choose: async () => "cancel" as const, surfaces: SURFACES, which });
    expect(result.outcome).toBe("declined");
    expect(await exists(profile())).toBe(false);
  });

  it("--yes writes without asking", async () => {
    const choose = vi.fn(async () => "cancel" as const);
    const result = await startCommand({ yes: true }, { log, home, interactive: true, choose, surfaces: SURFACES, which });
    expect(choose).not.toHaveBeenCalled();
    expect(result.outcome).toBe("written");
    expect(await exists(profile())).toBe(true);
  });

  it("never replaces an existing profile, even with --yes", async () => {
    await mkdir(join(home, ".harness"), { recursive: true });
    await writeFile(profile(), "mine: true\n");
    const result = await startCommand({ yes: true }, { log, home, interactive: true, surfaces: SURFACES, which });
    expect(result.outcome).toBe("exists");
    expect(await readFile(profile(), "utf8")).toBe("mine: true\n");
    expect(out()).toContain("Nothing was written");
  });

  it("treats a legacy ~/.claude/harness.yaml as an existing profile", async () => {
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(join(home, ".claude", "harness.yaml"), "legacy: true\n");
    const result = await startCommand({ yes: true }, { log, home, surfaces: SURFACES, which });
    expect(result.outcome).toBe("exists");
    expect(await exists(profile())).toBe(false);
  });

  it("--json reports tools and outcome, never prompts, and redacts the preview", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { api: { command: "api-mcp", env: { API_TOKEN: "s3cr3t-value-123456" } } } }),
    );
    const choose = vi.fn(async () => "write" as const);
    const result = await startCommand({ json: true }, { log, home, interactive: true, choose, surfaces: SURFACES, which });

    expect(choose).not.toHaveBeenCalled();
    expect(result.outcome).toBe("preview");
    expect(out()).not.toContain("s3cr3t-value-123456");
    const report = JSON.parse(out()) as {
      outcome: string;
      tools: Array<{ id: string; detected: boolean; counts: Record<string, number> }>;
    };
    expect(report.outcome).toBe("preview");
    expect(report.tools.find((t) => t.id === "claude-code")?.counts["mcp-server"]).toBe(1);
  });

  it("never writes a credential value into the file", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { api: { command: "api-mcp", env: { API_TOKEN: "s3cr3t-value-123456" } } } }),
    );
    await startCommand({ yes: true }, { log, home, surfaces: SURFACES, which });
    const written = await readFile(profile(), "utf8");
    expect(written).not.toContain("s3cr3t-value-123456");
    expect(written).toContain("${API_TOKEN}");
  });
});
