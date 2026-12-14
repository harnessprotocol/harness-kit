import { describe, expect, it } from "vitest";
import { directSkillActions } from "../../src/compile/skills.js";

const compiled = (frontmatter: string): string =>
  directSkillActions(
    "x",
    [{ path: "SKILL.md", content: `---\n${frontmatter}\n---\nbody\n` }],
    ["claude-code"],
    { joinPath: (...parts) => parts.join("/") },
    () => "skills",
  )[0]!.content;

describe("skill frontmatter", () => {
  it("slugs the name and shortens a long description at a space", () => {
    const out = compiled(`name:   My Skill  \ndescription: ${"word ".repeat(300)}`);
    expect(out).toContain("name: my-skill\n");
    expect(out).toMatch(/description: (word ){203}word…\n/);
  });

  it("keeps replacement characters in a description as written", () => {
    expect(compiled(`description: $& ${"a".repeat(1100)}`)).toContain("description: $&…");
  });

  it("stays fast on a long run of spaces", () => {
    const started = Date.now();
    compiled(`name:${" ".repeat(200_000)}\ndescription:${" ".repeat(200_000)}`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
