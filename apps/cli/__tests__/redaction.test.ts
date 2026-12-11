import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureCommand } from "../src/commands/capture.js";
import { compileCommand } from "../src/commands/compile.js";
import { diffCommand } from "../src/commands/diff.js";
import { fixCommand } from "../src/commands/fix.js";
import { importCommand } from "../src/commands/import.js";
import { statusCommand } from "../src/commands/status.js";
import { surfaceSyncCommand } from "../src/commands/surface-sync.js";
import { CliTestEnv } from "./helpers/cli-test-env.js";
import { fakeSecret } from "../../../packages/core/__tests__/helpers/fake-secret.js";

// Two shaped like real tokens, two that no pattern could recognize.
const tokenA = fakeSecret("ghp_", "A".repeat(36));
const tokenB = fakeSecret("ghp_", "B".repeat(36));
const plainA = fakeSecret("plain-", "aaaa");
const plainB = fakeSecret("plain-", "bbbb");

describe("commands never print credentials from tool configs", () => {
  const env = new CliTestEnv();
  let root: string;

  function write(path: string, content: string): void {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  const server = (token: string, plain: string) => ({
    type: "stdio",
    command: "npx",
    args: ["-y", "server", "--token", token],
    env: { API_TOKEN: token, ENDPOINT_ID: plain },
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "redaction-"));
    // The same server, defined differently by two tools.
    write("project/.mcp.json", JSON.stringify({ mcpServers: { shared: server(tokenA, plainA) } }));
    write("project/.vscode/mcp.json", JSON.stringify({ servers: { shared: server(tokenB, plainB) } }));
    write("project/CLAUDE.md", `Run with API_KEY=${tokenA}\n`);
    vi.stubEnv("HOME", join(root, "home"));
    vi.spyOn(process, "cwd").mockReturnValue(join(root, "project"));
    env.consoleLog = [];
    env.consoleError = [];
    env.setup();
  });

  afterEach(() => {
    env.restore();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const harness = [
    'version: "1"',
    "metadata:",
    "  name: t",
    "  description: d",
    "mcp-servers:",
    "  other:",
    "    transport: stdio",
    "    command: npx",
    "instructions:",
    "  operational: hello",
    "",
  ].join("\n");

  async function output(run: () => Promise<void>): Promise<string> {
    try {
      await run();
    } catch (e) {
      // diff exits 1 on drift.
      if (!String(e).includes("process.exit")) throw e;
    }
    const text = `${env.getLog()}\n${env.getError()}`;
    for (const secret of [tokenA, tokenB, plainA, plainB]) expect(text).not.toContain(secret);
    return text;
  }

  it("import --dry-run, including conflicts", async () => {
    const text = await output(() => importCommand({ dryRun: true }));
    // The harness-setup skill filters conflict lines by this shape.
    expect(text).toMatch(/^ {6}[a-z0-9-]+ \(.*\): \{/m);
    expect(text).toContain("<redacted>");
  });

  it("capture --json", async () => {
    const text = await output(() => captureCommand({ dryRun: true, json: true }));
    expect(text).toContain('"conflicts"');
    expect(text).toContain("<redacted>");
  });

  it("compile --dry-run, for servers harness.yaml does not define", async () => {
    write("project/harness.yaml", harness);
    const text = await output(() =>
      compileCommand(undefined, { target: "claude-code,copilot-vscode", dryRun: true }));
    expect(text).toContain('"shared"');
    expect(text).toContain("<redacted>");
  });

  it("diff", async () => {
    write("project/harness.yaml", harness);
    const text = await output(() => diffCommand(undefined, { target: "claude-code" }));
    expect(text).toContain("Run with API_KEY=<redacted>");
  });

  it("fix --json", async () => {
    write("project/harness.yaml", harness);
    const text = await output(() => fixCommand(undefined, { target: "claude-code", json: true }));
    expect(text).toContain("<redacted>");
  });

  it("status --json", async () => {
    write("project/.cursor/mcp.json", JSON.stringify({ mcpServers: { shared: server(tokenB, plainB) } }));
    const text = await output(() => statusCommand({ json: true }));
    expect(text).toContain('"diffs"');
    expect(text).toContain("<redacted>");
  });

  it("sync --prompt", async () => {
    // Marks grok-build as detected without relying on an app installed on this machine.
    mkdirSync(join(root, "project/.cursor"), { recursive: true });
    const text = await output(() =>
      surfaceSyncCommand({ from: "claude-code", to: ["grok-build"], scope: "project", prompt: true }));
    expect(text).toContain("shared");
    expect(text).toContain("${HARNESS_ENDPOINT_ID}");
  });

  it("a YAML syntax error does not echo the source line", async () => {
    write("project/harness.yaml", `env: {X: ${plainA}\n`);
    await output(() => compileCommand(undefined, { target: "claude-code", dryRun: true }));
    expect(env.exitCode).toBe(1);
  });
});
