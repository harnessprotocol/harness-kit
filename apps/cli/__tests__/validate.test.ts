import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resolve } from "node:path";
import { validateCommand } from "../src/commands/validate.js";
import { CliTestEnv } from "./helpers/cli-test-env.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");

describe("validate command", () => {
  let env: CliTestEnv;

  beforeEach(() => {
    env = new CliTestEnv();
    env.setup();
  });

  afterEach(() => {
    env.restore();
    vi.restoreAllMocks();
  });

  it("validates a valid harness.yaml file", async () => {
    const filePath = resolve(FIXTURES, "test-harness.yaml");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(0);
    expect(env.getLog()).toContain("PASS");
    expect(env.getLog()).toContain("is valid");
  });

  it("fails for an invalid harness.yaml file", async () => {
    const filePath = resolve(FIXTURES, "invalid-harness.yaml");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getLog()).toContain("FAIL");
  });

  it("fails when harness.yaml file is missing", async () => {
    const filePath = resolve(FIXTURES, "nonexistent.yaml");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getError()).toContain("No harness.yaml found");
    expect(env.getError()).toContain(filePath);
  });

  it("fails when version is missing", async () => {
    const filePath = resolve(FIXTURES, "missing-version.yaml");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getLog()).toContain("FAIL");
    expect(env.getLog()).toContain("version");
  });

  it("uses default harness.yaml when no path provided", async () => {
    // This test will fail because there's no harness.yaml in the test directory
    await expect(validateCommand()).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getError()).toContain("No harness.yaml found");
    expect(env.getError()).toContain("harness.yaml");
    expect(env.getError()).toContain("harness-kit import");
  });

  it("handles parse errors gracefully", async () => {
    const filePath = resolve(FIXTURES, "malformed.yaml");

    // Create a malformed YAML file
    const { writeFileSync } = await import("node:fs");
    writeFileSync(filePath, "invalid:\n  yaml:\n    - [unclosed", "utf-8");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getError()).toBeTruthy();

    // Cleanup
    const { unlinkSync } = await import("node:fs");
    unlinkSync(filePath);
  });

  it("prints migration warnings for a valid v2 doc with a legacy copilot vendor key", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "harness-validate-"));
    const filePath = join(dir, "harness.yaml");
    await writeFile(
      filePath,
      [
        'version: "2"',
        "kind: profile",
        "scope: project",
        "metadata:",
        "  name: legacy-keyed",
        "  description: Legacy-keyed v2 fixture",
        "vendor:",
        "  copilot:",
        "    chat.mode: agent",
        "",
      ].join("\n"),
      "utf-8",
    );

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(0);
    const log = env.getLog();
    expect(log).toContain("PASS");
    expect(log).toContain('renamed vendor key "copilot" to "copilot-vscode"');
    expect(log).toContain("migrate --write");
  });

  it("reports validation errors with details", async () => {
    const filePath = resolve(FIXTURES, "invalid-harness.yaml");

    await expect(validateCommand(filePath)).rejects.toThrow();

    expect(env.exitCode).toBe(1);
    expect(env.getLog()).toContain("failed validation");
  });
});
