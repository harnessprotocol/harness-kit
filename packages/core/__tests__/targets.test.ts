import { describe, it, expect } from "vitest";
import { TARGETS, getTarget, AGENTS_MD_TARGETS } from "../src/compile/targets.js";
import type { SurfaceId } from "../src/types.js";
import { getSurface } from "../src/surfaces/registry.js";
import { toBundle, fromBundle } from "../src/definitions/bundle.js";
import { detectPlatforms } from "../src/detect/detect-platforms.js";
import type { IntegrationTarget } from "../src/adapters/target-metadata.js";

// The literal table the registry replaced. getTarget() must keep returning
// these values until a later task corrects them deliberately.
const LEGACY_TARGETS: IntegrationTarget[] = [
  { id: "claude-code", label: "Claude Code", requiredBinary: "claude", skillsDir: null, globalSkillsDir: ".claude/skills", layout: "flat", instructionFile: "CLAUDE.md", mcpConfigFile: ".mcp.json", mcpConfigFormat: "json" },
  { id: "grok-build", label: "Grok Build", requiredBinary: "grok-build", skillsDir: ".cursor/skills", globalSkillsDir: ".cursor/skills", layout: "nested", instructionFile: ".cursor/rules/harness.mdc", mcpConfigFile: ".cursor/mcp.json", mcpConfigFormat: "json", envRefDialect: "vscode" },
  { id: "copilot-vscode", label: "GitHub Copilot", requiredBinary: "copilot", skillsDir: ".github/skills", globalSkillsDir: ".copilot/skills", layout: "flat", instructionFile: ".github/copilot-instructions.md", mcpConfigFile: ".vscode/mcp.json", mcpConfigFormat: "json", mcpRootKey: "servers", envRefDialect: "vscode" },
  { id: "codex", label: "OpenAI Codex", requiredBinary: "codex", skillsDir: ".agents/skills", globalSkillsDir: ".codex/skills", layout: "flat", instructionFile: "AGENTS.md", mcpConfigFile: null, mcpConfigFormat: null, skillsReadDirect: true },
  { id: "opencode", label: "OpenCode", skillsDir: ".opencode/skills", globalSkillsDir: ".config/opencode/skills", layout: "flat", instructionFile: "AGENTS.md", mcpConfigFile: "opencode.json", mcpConfigFormat: "json" },
  { id: "devin", label: "Devin", requiredBinary: "devin", skillsDir: ".windsurf/skills", globalSkillsDir: ".agents/skills", layout: "flat", instructionFile: "AGENTS.md", mcpConfigFile: null, mcpConfigFormat: null },
  { id: "gemini", label: "Gemini CLI", requiredBinary: "gemini", skillsDir: ".gemini/skills", globalSkillsDir: ".gemini/skills", layout: "flat", instructionFile: "AGENTS.md", mcpConfigFile: ".gemini/settings.json", mcpConfigFormat: "json" },
  { id: "junie", label: "Junie", requiredBinary: "junie", skillsDir: ".junie/skills", globalSkillsDir: ".junie/skills", layout: "flat", instructionFile: "AGENTS.md", mcpConfigFile: ".junie/mcp/mcp.json", mcpConfigFormat: "json" },
];

describe("TARGETS is derived from the registry", () => {
  it("keeps the legacy values and order for every compile surface", () => {
    // The nine AGENTS.md-family surfaces follow the legacy eight (Task 10).
    expect(TARGETS.slice(0, LEGACY_TARGETS.length)).toStrictEqual(LEGACY_TARGETS);
    for (const legacy of LEGACY_TARGETS) {
      expect(getTarget(legacy.id)).toStrictEqual(legacy);
    }
  });

  it("layout and read-direct live on the surface descriptor", () => {
    expect(getSurface("grok-build").skillsLayout).toBe("nested");
    expect(getSurface("codex").skillsReadDirect).toBe(true);
    expect(getSurface("grok-build").compileInstructionFile).toBe(".cursor/rules/harness.mdc");
  });

  it("fromBundle round-trips the compile fields", () => {
    const surface = {
      ...getSurface("grok-build"),
      skillsReadDirect: true as const,
      compileLabel: "L",
      compileRequiredBinary: "b",
      compileSkillsDir: null,
      compileGlobalSkillsDir: ".g/skills",
    };
    const bundle = toBundle({ surfaces: [surface], capabilityMatrix: [], bundleNumber: 1 });
    const revived = fromBundle(JSON.parse(JSON.stringify(bundle)));
    expect(revived.surfaces[0]).toEqual(surface);
  });

  it("detectPlatforms lists indicators in probe order, confident before ambiguous, surfaces in SURFACE_IDS order", async () => {
    const { MockFsProvider } = await import("./helpers/mock-fs.js");
    const fs = new MockFsProvider({
      "/project/.mcp.json": "{}",
      "/project/CLAUDE.md": "x",
      "/project/AGENTS.md": "x",
      "/project/.github/skills/a/SKILL.md": "x",
    });
    const result = await detectPlatforms(fs);
    expect(result).toEqual([
      { platform: "claude-code", indicators: ["CLAUDE.md", ".mcp.json"], needsConfirmation: false },
      { platform: "copilot-vscode", indicators: [".github/skills", ".github", "AGENTS.md"], needsConfirmation: false },
      { platform: "codex", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "grok-build", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "opencode", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "devin", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "gemini", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "junie", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "grok-cli", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "antigravity", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "qwen", indicators: ["AGENTS.md"], needsConfirmation: true },
      { platform: "amp", indicators: ["AGENTS.md"], needsConfirmation: true },
    ]);
  });
});

describe("TARGETS registry", () => {
  it("contains the 8 legacy platforms and the 9 AGENTS.md-family surfaces", () => {
    const ids = TARGETS.map((t) => t.id);
    const expected: SurfaceId[] = [
      "claude-code", "grok-build", "copilot-vscode",
      "codex", "opencode", "devin", "gemini", "junie",
      "grok-cli", "antigravity", "zed", "cline", "goose", "kilo", "kiro", "qwen", "amp",
    ];
    expect(ids).toEqual(expected);
  });

  it("every target has required fields", () => {
    for (const target of TARGETS) {
      expect(target.id).toBeTruthy();
      expect(target.label).toBeTruthy();
      expect(target.layout).toMatch(/^flat|nested$/);
      // mcpConfigFormat is null iff mcpConfigFile is null
      expect(target.mcpConfigFile === null).toBe(target.mcpConfigFormat === null);
    }
  });

  it("claude-code has null skillsDir (uses plugin install system)", () => {
    expect(getTarget("claude-code").skillsDir).toBeNull();
  });

  it("declares an explicit personal skill catalog path for every target", () => {
    for (const target of TARGETS) {
      expect(target.globalSkillsDir).toMatch(/^\./);
    }
    expect(getTarget("codex").globalSkillsDir).toBe(".codex/skills");
    expect(getTarget("opencode").globalSkillsDir).toBe(".config/opencode/skills");
  });

  it("writes Devin's and Cline's personal skills where their docs say they read them", () => {
    expect(getTarget("devin").globalSkillsDir).toBe(".agents/skills");
    expect(getTarget("cline").globalSkillsDir).toBe(".cline/skills");
  });

  it("cursor uses nested layout", () => {
    expect(getTarget("grok-build").layout).toBe("nested");
  });

  it("all other targets use flat layout", () => {
    const nonNested = TARGETS.filter((t) => t.id !== "grok-build");
    for (const t of nonNested) {
      expect(t.layout, `${t.id} should be flat`).toBe("flat");
    }
  });

  it("codex has skillsReadDirect flag", () => {
    expect(getTarget("codex").skillsReadDirect).toBe(true);
  });

  it("windsurf has null mcpConfigFile (global-only)", () => {
    expect(getTarget("devin").mcpConfigFile).toBeNull();
    expect(getTarget("devin").mcpConfigFormat).toBeNull();
  });

  it("codex has null mcpConfigFile (TOML not yet supported)", () => {
    expect(getTarget("codex").mcpConfigFile).toBeNull();
    expect(getTarget("codex").mcpConfigFormat).toBeNull();
  });

  it("getTarget throws for unknown id", () => {
    expect(() => getTarget("unknown" as SurfaceId)).toThrow("Unknown target: unknown");
  });
});

describe("AGENTS_MD_TARGETS", () => {
  it("includes codex, opencode, windsurf, gemini, junie", () => {
    const expected: SurfaceId[] = [
      "codex", "opencode", "devin", "gemini", "junie",
      "grok-cli", "antigravity", "zed", "cline", "goose", "kilo", "kiro", "qwen", "amp",
    ];
    for (const id of expected) {
      expect(AGENTS_MD_TARGETS).toContain(id);
    }
  });

  it("does not include claude-code, cursor, or copilot-vscode", () => {
    expect(AGENTS_MD_TARGETS).not.toContain("claude-code");
    expect(AGENTS_MD_TARGETS).not.toContain("grok-build");
    expect(AGENTS_MD_TARGETS).not.toContain("copilot-vscode");
  });
});
