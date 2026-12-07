import { describe, it, expect } from "vitest";
import { compileSkills } from "../src/compile/skills.js";
import { MockFsProvider } from "./helpers/mock-fs.js";
import type { HarnessConfig } from "../src/types.js";

function makeConfig(plugins: HarnessConfig["plugins"] = []): HarnessConfig {
  return {
    version: "1",
    metadata: { name: "test", description: "test" },
    plugins,
  };
}

describe("compileSkills", () => {
  it("compiles direct v2 skills to Claude Code and Codex project directories", async () => {
    const fs = new MockFsProvider({
      "/project/skills/review/SKILL.md": "---\nname: review\n---\n\n# Review",
      "/project/skills/review/scripts/check.sh": "#!/bin/sh\necho ok\n",
    });
    const config: HarnessConfig = {
      version: "2",
      metadata: { name: "direct", description: "direct" },
      skills: [{ name: "review", source: "./skills/review" }],
    };
    const { files, skippedPlugins } = await compileSkills(config, ["claude-code", "codex"], fs);
    expect(skippedPlugins).toEqual([]);
    expect(files.map((file) => file.path)).toEqual([
      ".claude/skills/review/SKILL.md",
      ".claude/skills/review/scripts/check.sh",
      ".agents/skills/review/SKILL.md",
      ".agents/skills/review/scripts/check.sh",
    ]);
  });

  it("copies SKILL.md to target directories", async () => {
    const fs = new MockFsProvider({
      "/home/user/.claude/skills/explain/SKILL.md":
        "---\nname: explain\ndescription: Layered explanations\n---\n\n# Explain",
    });

    const config = makeConfig([
      { name: "explain", source: "siracusa5/harness-kit" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe(".cursor/skills/explain/SKILL.md");
    expect(files[0].content).toContain("# Explain");
    expect(skippedPlugins).toHaveLength(0);
  });

  it("skips Claude Code (uses plugin install system)", async () => {
    const fs = new MockFsProvider({
      "/home/user/.claude/skills/explain/SKILL.md":
        "---\nname: explain\n---\n\n# Explain",
    });

    const config = makeConfig([
      { name: "explain", source: "siracusa5/harness-kit" },
    ]);

    const { files } = await compileSkills(config, ["claude-code"], fs);
    expect(files).toHaveLength(0);
  });

  it("reports skipped plugins when SKILL.md not found", async () => {
    const fs = new MockFsProvider();
    const config = makeConfig([
      { name: "missing-plugin", source: "someone/repo" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(files).toHaveLength(0);
    expect(skippedPlugins).toHaveLength(1);
    expect(skippedPlugins[0]).toContain("missing-plugin");
    expect(skippedPlugins[0]).toContain("skipped");
  });

  it("renames dependencies to compatibility in frontmatter", async () => {
    const fs = new MockFsProvider({
      "/home/user/.claude/skills/test/SKILL.md":
        "---\nname: test\ndescription: Test skill\ndependencies: node >= 18\n---\n\n# Test",
    });

    const config = makeConfig([
      { name: "test", source: "test/repo" },
    ]);

    const { files } = await compileSkills(config, ["grok-build"], fs);
    expect(files[0].content).toContain("compatibility:");
    expect(files[0].content).not.toContain("dependencies:");
  });

  it("copies to both Cursor and Copilot directories", async () => {
    const fs = new MockFsProvider({
      "/home/user/.claude/skills/explain/SKILL.md":
        "---\nname: explain\n---\n\n# Explain",
    });

    const config = makeConfig([
      { name: "explain", source: "siracusa5/harness-kit" },
    ]);

    const { files } = await compileSkills(config, ["grok-build", "copilot-vscode"], fs);
    expect(files).toHaveLength(2);
    expect(files.map((f) => f.path)).toContain(".cursor/skills/explain/SKILL.md");
    expect(files.map((f) => f.path)).toContain(".github/skills/explain/SKILL.md");
  });

  // ── Phase 3: manifest-first resolution ──────────────────────

  it("uses inline plugin.skills path from harness.yaml", async () => {
    const fs = new MockFsProvider({
      "/project/skills/my-skill/SKILL.md": "---\nname: my-skill\n---\n\n# My Skill",
    });

    const config = makeConfig([
      {
        name: "my-skill",
        source: "owner/repo",
        skills: [{ name: "my-skill", path: "skills/my-skill/SKILL.md" }],
      },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(skippedPlugins).toHaveLength(0);
    expect(files[0].content).toContain("# My Skill");
  });

  it("reads plugin.json manifest from local source directory", async () => {
    const fs = new MockFsProvider({
      "/project/plugins/my-plugin/plugin.json": JSON.stringify({
        skills: [{ name: "my-skill", path: "skills/SKILL.md" }],
      }),
      "/project/plugins/my-plugin/skills/SKILL.md": "---\nname: my-skill\n---\n\n# From Manifest",
    });

    const config = makeConfig([
      { name: "my-plugin", source: "./plugins/my-plugin" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(skippedPlugins).toHaveLength(0);
    expect(files[0].content).toContain("# From Manifest");
  });

  it("falls back to walker when source dir has no plugin.json", async () => {
    const fs = new MockFsProvider({
      "/project/plugins/my-plugin/SKILL.md": "---\nname: my-plugin\n---\n\n# Walked",
    });

    const config = makeConfig([
      { name: "my-plugin", source: "./plugins/my-plugin" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(skippedPlugins).toHaveLength(0);
    expect(files[0].content).toContain("# Walked");
  });

  it("checks harness cache for remote source plugins", async () => {
    const fs = new MockFsProvider({
      "/home/user/.harness/cache/owner/repo/SKILL.md": "---\nname: remote\n---\n\n# Cached",
    });

    const config = makeConfig([
      { name: "remote", source: "owner/repo" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(skippedPlugins).toHaveLength(0);
    expect(files[0].content).toContain("# Cached");
  });

  it("falls back to legacy paths when source dir not found", async () => {
    const fs = new MockFsProvider({
      "/home/user/.claude/skills/explain/SKILL.md": "---\nname: explain\n---\n\n# Legacy",
    });

    const config = makeConfig([
      { name: "explain", source: "nonexistent/repo" },
    ]);

    const { files, skippedPlugins } = await compileSkills(config, ["grok-build"], fs);
    expect(skippedPlugins).toHaveLength(0);
    expect(files[0].content).toContain("# Legacy");
  });
});
