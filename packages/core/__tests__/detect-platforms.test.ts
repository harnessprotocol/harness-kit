import { describe, it, expect } from "vitest";
import { detectPlatforms } from "../src/detect/detect-platforms.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

describe("detectPlatforms", () => {
  it("detects Claude Code from CLAUDE.md", async () => {
    const fs = new MockFsProvider({
      "/project/CLAUDE.md": "# Claude instructions",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("claude-code");
    expect(result[0].indicators).toContain("CLAUDE.md");
    expect(result[0].needsConfirmation).toBe(false);
  });

  it("detects Cursor from .cursor directory", async () => {
    const fs = new MockFsProvider({
      "/project/.cursor/rules/test.mdc": "rule",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("grok-build");
  });

  it("detects Copilot from copilot-instructions.md", async () => {
    const fs = new MockFsProvider({
      "/project/.github/copilot-instructions.md": "instructions",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("copilot-vscode");
    expect(result[0].needsConfirmation).toBe(false);
  });

  it("flags .github as ambiguous for Copilot", async () => {
    const fs = new MockFsProvider({
      "/project/.github/workflows/ci.yml": "name: CI",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("copilot-vscode");
    expect(result[0].needsConfirmation).toBe(true);
  });

  it("detects multiple platforms", async () => {
    const fs = new MockFsProvider({
      "/project/CLAUDE.md": "# Claude",
      "/project/.cursor/rules/test.mdc": "rule",
      "/project/.vscode/mcp.json": "{}",
    });
    const result = await detectPlatforms(fs);
    expect(result.length).toBeGreaterThanOrEqual(2);
    const platforms = result.map((r) => r.platform);
    expect(platforms).toContain("claude-code");
    expect(platforms).toContain("grok-build");
  });

  it("returns empty array when nothing detected", async () => {
    const fs = new MockFsProvider({});
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(0);
  });

  it("detects Codex from .codex directory", async () => {
    const fs = new MockFsProvider({
      "/project/.codex/config.toml": "[mcp]",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("codex");
    expect(result[0].needsConfirmation).toBe(false);
  });

  it("detects OpenCode from opencode.json", async () => {
    const fs = new MockFsProvider({
      "/project/opencode.json": "{}",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("opencode");
  });

  it("detects Windsurf from .windsurf directory", async () => {
    const fs = new MockFsProvider({
      "/project/.windsurf/rules.md": "rules",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("devin");
  });

  it("detects Gemini from .gemini directory", async () => {
    const fs = new MockFsProvider({
      "/project/.gemini/settings.json": "{}",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("gemini");
  });

  it("detects Junie from .junie directory", async () => {
    const fs = new MockFsProvider({
      "/project/.junie/guidelines.md": "guidelines",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("junie");
  });

  it("detects pi from .pi directory as a confident indicator", async () => {
    const fs = new MockFsProvider({
      "/project/.pi/skills/x/SKILL.md": "# skill",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(1);
    expect(result[0].platform).toBe("pi");
    expect(result[0].indicators).toContain(".pi");
    expect(result[0].needsConfirmation).toBe(false);
  });

  it("does not report pi for an empty project", async () => {
    const fs = new MockFsProvider({});
    const result = await detectPlatforms(fs);
    expect(result.map((r) => r.platform)).not.toContain("pi");
  });

  it("detects pi and cursor together without interference", async () => {
    const fs = new MockFsProvider({
      "/project/.pi/skills/x/SKILL.md": "# skill",
      "/project/.cursor/rules/test.mdc": "rule",
    });
    const result = await detectPlatforms(fs);
    expect(result).toHaveLength(2);
    const platforms = result.map((r) => r.platform);
    expect(platforms).toContain("pi");
    expect(platforms).toContain("grok-build");
    for (const entry of result) {
      expect(entry.needsConfirmation).toBe(false);
    }
  });
});
