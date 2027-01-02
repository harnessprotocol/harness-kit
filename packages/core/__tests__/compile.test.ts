import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile, computeSourceFingerprint } from "../src/compile/compile.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");

function loadFixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8");
}

describe("compile", () => {
  it("compiles a valid harness for claude-code (dry-run)", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const result = await compile(yaml, ["claude-code"], fs, { dryRun: true });

    expect(result.harnessName).toBe("my-harness");
    expect(result.targets).toEqual(["claude-code"]);
    expect(result.files.length).toBeGreaterThan(0);

    // Should have operational, behavioral, mcp-servers, permissions
    const slots = result.files.map((f) => f.slot);
    expect(slots).toContain("operational");
    expect(slots).toContain("behavioral");
    expect(slots).toContain("mcp-servers");
    expect(slots).toContain("permissions");
  });

  it("compiles for all targets (dry-run)", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const result = await compile(
      yaml,
      ["claude-code", "grok-build", "copilot-vscode"],
      fs,
      { dryRun: true },
    );

    expect(result.targets).toHaveLength(3);

    // Claude Code files
    expect(result.files.some((f) => f.path === "CLAUDE.md")).toBe(true);
    expect(result.files.some((f) => f.path === "AGENT.md")).toBe(true);
    expect(result.files.some((f) => f.path === ".mcp.json")).toBe(true);

    // Cursor files
    expect(result.files.some((f) => f.path === ".cursor/rules/harness.mdc")).toBe(true);
    expect(result.files.some((f) => f.path === ".cursor/mcp.json")).toBe(true);

    // Copilot files
    expect(result.files.some((f) => f.path === ".github/copilot-instructions.md")).toBe(true);
    // Claude Code and Copilot share .mcp.json, so it is planned once.
    expect(result.files.filter((f) => f.path === ".mcp.json")).toHaveLength(1);
    expect(result.files.some((f) => f.path === ".vscode/mcp.json")).toBe(false);
  });

  it("throws on invalid harness.yaml", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("invalid-harness.yaml");

    await expect(
      compile(yaml, ["claude-code"], fs),
    ).rejects.toThrow("validation failed");
  });

  it("writes files when not dry-run", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    await compile(yaml, ["claude-code"], fs, { dryRun: false });

    // Files should exist in the mock filesystem
    const claudeMd = fs.getFile("/project/CLAUDE.md");
    expect(claudeMd).toBeDefined();
    expect(claudeMd).toContain("<!-- BEGIN harness:my-harness:operational -->");

    const mcpJson = fs.getFile("/project/.mcp.json");
    expect(mcpJson).toBeDefined();
    expect(JSON.parse(mcpJson!).mcpServers.postgres).toBeDefined();
  });

  it("generates correct marker format", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const result = await compile(yaml, ["claude-code"], fs, { dryRun: true });
    const ops = result.files.find(
      (f) => f.slot === "operational" && f.platform === "claude-code",
    );

    expect(ops!.content).toMatch(
      /<!-- BEGIN harness:my-harness:operational -->/,
    );
    expect(ops!.content).toMatch(
      /<!-- END harness:my-harness:operational -->/,
    );
  });

  it("includes Cursor .mdc frontmatter", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const result = await compile(yaml, ["grok-build"], fs, { dryRun: true });
    const ops = result.files.find(
      (f) => f.slot === "operational" && f.platform === "grok-build",
    );

    expect(ops!.content).toContain("description: Harness operational instructions");
    expect(ops!.content).toContain("alwaysApply: true");
  });

  it("reports warnings for non-enforceable deny permissions", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const result = await compile(yaml, ["grok-build"], fs, { dryRun: true });
    expect(result.warnings.some((w) => w.includes("not machine-enforceable"))).toBe(true);
  });
});

// ── Phase 5: fingerprint + cache ─────────────────────────────

describe("computeSourceFingerprint", () => {
  it("returns a 64-char hex string", () => {
    const yaml = loadFixture("valid-harness.yaml");
    const { config } = { config: { version: "1", plugins: [] } };
    const h = computeSourceFingerprint(yaml, config as never);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same input", () => {
    const yaml = loadFixture("valid-harness.yaml");
    const config = { version: "1" as const, plugins: [] };
    expect(computeSourceFingerprint(yaml, config)).toBe(
      computeSourceFingerprint(yaml, config),
    );
  });

  it("differs when yaml content changes", () => {
    const config = { version: "1" as const, plugins: [] };
    const h1 = computeSourceFingerprint("content-a", config);
    const h2 = computeSourceFingerprint("content-b", config);
    expect(h1).not.toBe(h2);
  });
});

describe("compile fingerprint cache", () => {
  it("returns upToDate on second identical compile", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    const r1 = await compile(yaml, ["claude-code"], fs);
    expect(r1.upToDate).toBe(false);

    const r2 = await compile(yaml, ["claude-code"], fs);
    expect(r2.upToDate).toBe(true);
    expect(r2.files).toHaveLength(0);
  });

  it("recompiles when --force is set", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    await compile(yaml, ["claude-code"], fs);
    const r2 = await compile(yaml, ["claude-code"], fs, { force: true });
    expect(r2.upToDate).toBe(false);
    expect(r2.files.length).toBeGreaterThan(0);
  });

  it("recompiles when targets change", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    await compile(yaml, ["claude-code"], fs);
    const r2 = await compile(yaml, ["grok-build"], fs);
    expect(r2.upToDate).toBe(false);
  });

  it("dry-run never writes cache", async () => {
    const fs = new MockFsProvider();
    const yaml = loadFixture("valid-harness.yaml");

    await compile(yaml, ["claude-code"], fs, { dryRun: true });
    // Second dry-run should NOT return upToDate (cache wasn't written)
    const r2 = await compile(yaml, ["claude-code"], fs, { dryRun: true });
    expect(r2.upToDate).toBe(false);
  });
});
