import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeFsProvider } from "../src/fs-node.js";
import { skillSourceRefusal } from "../src/portability/source-policy.js";
import type { InstalledFile, InstalledFolder } from "../src/security/installed.js";
import { planSkillInstall } from "../src/sources/plan-skill-install.js";
import {
  formatSkillSources,
  isNewSkill,
  parseSkillSources,
  skillSourceUrl,
  sourceSkill,
  unwritableReason,
  withSeen,
} from "../src/sources/skill-sources.js";
import type { SurfaceId } from "../src/surfaces/types.js";

const file = (path: string, text = "x"): InstalledFile => ({ path, text, size: Buffer.byteLength(text), head: [] });

describe("source addresses", () => {
  it.each([
    ["acme/Skills", "https://github.com/acme/skills"],
    [" https://GitHub.com/Acme/skills.git/ ", "https://github.com/acme/skills"],
    ["https://www.github.com/acme/skills", "https://github.com/acme/skills"],
    ["https://git.example.com:8443/Team/group/skills.git", "https://git.example.com:8443/Team/group/skills"],
  ])("reads %s", (input, url) => expect(skillSourceUrl(input)).toBe(url));

  it.each([
    "",
    "acme",
    "http://github.com/a/b",
    "git@github.com:a/b",
    "ext::sh -c id",
    "--upload-pack=id",
    "https://me:pw@github.com/a/b",
    "https://github.com/a/b/tree/main/x",
    "https://github.com/a",
    "https://example.com/",
    "https://example.com/a?b=c",
    "https://example.com/a%2fb",
  ])("refuses %s", (input) => expect(() => skillSourceUrl(input)).toThrow());
});

describe("the sources file", () => {
  it("round-trips, and refuses what it cannot read", () => {
    const sources = [{ url: "https://github.com/a/b", addedAt: "2027-01-02T00:00:00Z", seen: ["x"] }];
    expect(parseSkillSources(formatSkillSources(sources))).toEqual(sources);
    expect(parseSkillSources(null)).toEqual([]);
    expect(() => parseSkillSources('{"sources":[{"url":1}]}')).toThrow("not in the expected form");
  });

  it("marks a skill new until it is seen, and again after it left and came back", () => {
    let source = { url: "u", addedAt: "", seen: ["a"] };
    expect([isNewSkill(source, "a"), isNewSkill(source, "b")]).toEqual([false, true]);
    source = withSeen(source, ["a", "b"], ["b"]);
    expect(source.seen).toEqual(["a", "b"]);
    source = withSeen(source, ["a"], []);
    expect(isNewSkill(source, "b")).toBe(true);
  });
});

describe("what a repository says about a skill", () => {
  const named = (name: string, path = "skills/folder") => sourceSkill("https://github.com/a/repo", path, `---\nname: ${name}\n---\n`).name;
  it("takes only a name that is safe as a folder", () => {
    expect(named("pdf")).toBe("pdf");
    expect(named("../../.ssh")).toBe("folder");
    expect(named("con")).toBe("folder");
    expect(named("..", "")).toBe("repo");
    expect(named("p\u0440df")).toBe("folder");
    expect(named("..", "skills/a b")).toBeNull();
  });
  it.each([
    [">", "a b c"],
    ["|-", "a b c"],
    ["", "a b c"],
    ["'one line'", "one line"],
  ])("reads a description written as %j", (value, text) => {
    const manifest = `---\r\nname: x\r\ndescription: ${value}\r\n  a b\r\n\r\n  c\r\nlicense: MIT\r\n---\r\nBody\r\n`;
    expect(sourceSkill("u", "x", manifest).description).toBe(text);
  });
  it("stays quick on a manifest made to be slow", () => {
    const started = performance.now();
    for (let i = 0; i < 200; i += 1) sourceSkill("u", "x", "---\n".repeat(2_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
  it("shows no hidden or direction characters", () => {
    expect(sourceSkill("u", "x", "---\nname: x\ndescription: safe\u202E\u200Btxt\u0007 end\n---").description).toBe("safe txt end");
  });
  it.each([
    [{ ...file("a"), symlink: true }, "a link"],
    [file(".git/hooks/x"), "a hidden file"],
    [file("a/../b"), "a hidden file"],
    [file("a\\b"), "an unsafe file name"],
    [file("a//b"), "an unsafe file name"],
    [file("a\u202Eb"), "an unsafe file name"],
    [{ ...file("a"), text: undefined }, "too large"],
    [{ ...file("a", "\uFFFD"), size: 1 }, "not text"],
    [file("docs/a b.md"), null],
  ])("says why a file is left out: %#", (input, why) => expect(unwritableReason(input)).toBe(why));
});

describe("planSkillInstall", () => {
  let home: string;
  let fs: NodeFsProvider;
  const put = async (path: string, text: string) => {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), text);
  };
  const SKILL = [file("SKILL.md", "---\nname: pdf\n---\n"), file("scripts/run.sh", "echo")];
  const plan = (to: SurfaceId[], files = SKILL, replace = false, unlisted = 0) =>
    planSkillInstall(fs, { name: "pdf", folder: { files, unlisted } satisfies InstalledFolder }, { to, replace }, { projectRoot: null, homeRoot: home, platform: "darwin" });
  const paths = (result: Awaited<ReturnType<typeof plan>>) => result.changes.map((c) => c.path.slice(home.length + 1));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "hk-sources-"));
    fs = new NodeFsProvider(home);
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it("writes every file, once for tools that share a folder", async () => {
    const result = await plan(["claude-code", "codex", "codex"]);
    expect(result.items.map((i) => i.outcome)).toEqual(["install", "install", "shared"]);
    expect(paths(result)).toEqual([
      ".claude/skills/pdf/SKILL.md",
      ".claude/skills/pdf/scripts/run.sh",
      ".agents/skills/pdf/SKILL.md",
      ".agents/skills/pdf/scripts/run.sh",
    ]);
  });

  it("names the files it leaves out", async () => {
    const result = await plan(["claude-code"], [...SKILL, { ...file("font.ttf", "\uFFFD"), size: 1 }]);
    expect(result.leftOut).toEqual([{ path: "font.ttf", why: "not text" }]);
    expect(result.changes).toHaveLength(2);
  });

  it("leaves a different skill of that name alone until told to replace it, and never deletes", async () => {
    await put(".claude/skills/pdf/SKILL.md", "mine");
    await put(".claude/skills/pdf/notes.md", "mine too");
    const first = await plan(["claude-code"]);
    expect(first.items).toEqual([{ surface: "claude-code", outcome: "differs", keeps: ["notes.md"] }]);
    expect(first.changes).toEqual([]);
    const second = await plan(["claude-code"], SKILL, true);
    expect(second.changes.map((c) => [c.before, c.after === null])).toEqual([["mine", false], [null, false]]);
  });

  it("reports a skill that is already there", async () => {
    for (const { path, text } of SKILL) await put(`.claude/skills/pdf/${path}`, text!);
    expect(await plan(["claude-code"])).toMatchObject({ items: [{ outcome: "same" }], changes: [] });
  });

  it("writes through no link, at any depth", async () => {
    await put("elsewhere/x", "x");
    await put(".claude/skills/pdf/SKILL.md", "mine");
    await symlink(join(home, "elsewhere"), join(home, ".claude/skills/pdf/scripts"));
    const result = await plan(["claude-code"], SKILL, true);
    expect(result.items[0]).toMatchObject({ outcome: "refused", reason: expect.stringContaining("is a link") });
    expect(result.changes).toEqual([]);
  });

  it("does not overwrite a file undo could not put back", async () => {
    await mkdir(join(home, ".claude/skills/pdf"), { recursive: true });
    await writeFile(join(home, ".claude/skills/pdf/SKILL.md"), Buffer.from([0xff, 0xfe, 0x00]));
    expect((await plan(["claude-code"], SKILL, true)).items[0]!.outcome).toBe("refused");
  });

  it("does not turn a switched-off skill back on", async () => {
    await put(".claude/skills/pdf/SKILL.md.off", "---\nname: pdf\n---\n");
    const result = await plan(["claude-code", "codex"]);
    // Whatever marks it off for this tool, nothing is written over an existing folder unasked.
    expect(result.changes.every((c) => !c.path.includes(".claude/"))).toBe(true);
  });

  it("refuses what it cannot install whole", async () => {
    expect((await plan(["claude-code"], [...SKILL, file("Scripts/RUN.sh")])).refused).toContain("same file");
    expect((await plan(["claude-code"], [file("a.md")])).refused).toContain("SKILL.md");
    expect((await plan(["claude-code"], SKILL, false, 1)).refused).toContain("too many");
  });
});

describe("policy", () => {
  const skill = { repository: "git.example.com/team/repo", source: "git.example.com/team/repo/skills/a", commit: "c", digest: "d" };
  it("applies allow and deny rules to any host", () => {
    expect(skillSourceRefusal(skill, [])).toBeNull();
    expect(skillSourceRefusal(skill, [{ skills: { "allowed-sources": ["acme/tools"] } }])).toContain("allowlist");
    expect(skillSourceRefusal(skill, [{ skills: { "denied-sources": ["git.example.com/Team/*"] } }])).toContain("denied");
  });
});
