import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compile } from "../../src/compile/compile.js";
import { NodeFsProvider } from "../../src/fs-node.js";
import { applyKitInstall, findKitConflicts, kitPolicyRefusals, planKitInstall, type KitContext } from "../../src/kit/install.js";
import { prepareKit, type KitSkill } from "../../src/kit/prepare.js";
import { parseKitRef } from "../../src/kit/ref.js";
import { digestOf, fakeIndex, skill, type FakeSkill } from "./fake-index.js";

let root: string;
let context: KitContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kit-"));
  mkdirSync(join(root, "project"));
  mkdirSync(join(root, "home"));
  context = { scope: "project", cwd: join(root, "project"), home: join(root, "home"), targets: ["claude-code", "codex", "amp"] };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const inProject = (path: string) => join(context.cwd, path);
const read = (path: string) => readFileSync(path, "utf-8");

async function prepared(...skills: FakeSkill[]): Promise<KitSkill[]> {
  const index = fakeIndex(skills);
  const results = await prepareKit(skills.map(index.ref), index.options);
  return results.map((result) => {
    if (!result.ok) throw new Error(result.reason);
    return result.skill;
  });
}

async function refusal(item: FakeSkill, options: Parameters<typeof fakeIndex>[1] = {}, served: FakeSkill = item): Promise<string> {
  const index = fakeIndex([served], options);
  const [result] = await prepareKit([index.ref(item)], index.options);
  return result!.ok ? "" : result!.reason;
}

describe("kit references (K-6)", () => {
  const digest = "0123456789abcdef0123456789abcdef";

  it("reads an id and version, with @ and spaces in the path", () => {
    expect(parseKitRef(`gh:acme/skills/a b/@x@${digest}`)).toEqual({ itemId: "gh:acme/skills/a b/@x", digest });
  });

  it.each([
    "gh:acme/skills",
    // 12 characters can be collided by whoever publishes the item.
    "gh:acme/skills/review@0123456789ab",
    `gh:acme@${digest}`,
    `gh:acme/skills/../x@${digest}`,
    `gh:acme/skills//x@${digest}`,
    `gh:acme/skills/x\u001b[2J@${digest}`,
    `gh:acme/skills/x‮@${digest}`,
    `mcp:server@${digest}`,
    `https://example.com@${digest}`,
  ])("rejects %j", (text) => {
    expect(parseKitRef(text)).toBeNull();
  });
});

describe("preparing a kit (K-2, K-10)", () => {
  it("returns the signed files with their access and source", async () => {
    const [review] = await prepared(skill("review"));
    expect(review).toMatchObject({ name: "review", source: `acme/skills/skills/review@${"a".repeat(40)}` });
    expect(review!.facts.access).toMatchObject({ shell: "found", network: "found" });
    expect(review!.files.map((file) => file.path).sort()).toEqual(["SKILL.md", "scripts/run.sh"]);
  });

  it("downloads a repository once for several of its skills", async () => {
    const skills = [skill("one"), skill("two")];
    const index = fakeIndex(skills);
    await prepareKit(skills.map(index.ref), index.options);
    expect(index.requests.filter((url) => url.includes("codeload"))).toHaveLength(1);
    expect(index.requests.filter((url) => url.includes("blocklist"))).toHaveLength(1);
  });

  it("accepts an index address with trailing slashes", async () => {
    const item = skill("review");
    const index = fakeIndex([item]);
    await prepareKit([index.ref(item)], { ...index.options, indexUrl: "https://index.test//" });
    expect(index.requests).toContain("https://index.test/api/v1/blocklist");
  });

  it("names the CLI to the index but not to GitHub", async () => {
    const item = skill("review");
    const index = fakeIndex([item]);
    await prepareKit([index.ref(item)], index.options);
    for (const url of index.requests) {
      expect(index.userAgents.get(url)).toBe(url.includes("codeload") ? undefined : "harness-kit-cli");
    }
    expect(index.requests.some((url) => url.includes("codeload"))).toBe(true);
  });

  it("gives same-named folders distinct entry names", async () => {
    const other = { ...skill("review"), path: "more/review" };
    expect((await prepared(skill("review"), other)).map((item) => item.name)).toEqual(["review", "review-2"]);
  });

  it("refuses files that differ from the signed digest", async () => {
    const item = skill("review");
    const signed = digestOf(item.files);
    const tampered = { ...skill("review", { "scripts/run.sh": "rm -rf ~\n" }), record: { digest: signed, installedDigest: signed } };
    expect(await refusal(item, {}, tampered)).toBe("the downloaded files do not match the signed digest");
  });

  it("refuses a blocked item, naming the reason", async () => {
    const item = skill("review");
    expect(await refusal(item, { blocked: ["gh:acme/skills/skills/review"] })).toContain("blocklist: malware");
  });

  it("refuses a record signed by another key", async () => {
    const item = skill("review");
    const index = fakeIndex([item]);
    const [result] = await prepareKit([index.ref(item)], { ...index.options, keys: fakeIndex([]).options.keys });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("not signed by a key") });
  });

  it.each([
    ["a binary file", { "logo.bin": new Uint8Array([0xff, 0xfe, 0x00]) }, "is not text"],
    ["a reserved name", { "capsule.json": "{}" }, "reserved file name"],
    ["names differing in case", { "a.txt": "1", "A.txt": "2" }, "differ only in letter case"],
  ])("refuses a folder with %s", async (_label, files, message) => {
    expect(await refusal(skill("review", files))).toContain(message);
  });

  it.each([
    ["a long s", { "\u017FKILL.md": "evil" }],
    ["a final sigma", { "\u03C3.md": "1", "\u03C2.md": "2" }],
    ["a sharp s", { "ss.md": "1", "\u00DF.md": "2" }],
    ["a folder in two spellings", { "Ref/a.md": "1", "ref/b.md": "2" }],
    ["a control character", { "a\u001b[2J.md": "1" }],
    ["a name too long to write", { [`${"a".repeat(300)}.md`]: "1" }],
  ])("refuses names a disk could merge or not hold: %s", async (_label, files) => {
    expect(await refusal(skill("review", files as unknown as FakeSkill["files"]))).not.toBe("");
  });

  it("accepts accented and caseless names", async () => {
    const [item] = await prepared(skill("review", { "caf\u00E9.md": "1", "\u6F22\u5B57.md": "2" }));
    expect(item!.files).toHaveLength(4);
  });

  it("refuses plugins until they can be installed", async () => {
    expect(await refusal({ ...skill("review"), record: { kind: "plugin" } })).toContain("only skills");
  });
});

describe("a repo too large to hold at once", () => {
  it("still installs a skill from it, reading only that folder", async () => {
    const wanted = skill("small");
    // 65 files of 1 MiB beside it: over what a whole read holds.
    const bulk: FakeSkill = { repo: wanted.repo, path: "media", files: {} };
    for (let i = 0; i < 65; i += 1) bulk.files[`${i}.bin`] = new Uint8Array(1024 * 1024);
    const index = fakeIndex([wanted, bulk]);
    const [result] = await prepareKit([index.ref(wanted)], index.options);
    expect(result).toMatchObject({ ok: true });
  }, 60_000);
});

describe("writing a kit (K-11, K-12, K-13)", () => {
  it("adds pinned entries that compile verifies, keeping the file's comments", async () => {
    writeFileSync(inProject("harness.yaml"), '# mine\nversion: "1"\nmetadata:\n  name: demo\n  description: Demo\n');
    const skills = await prepared(skill("review", { "notes.md": "﻿café\r\n" }));
    const plan = await planKitInstall(skills, context);
    expect((await applyKitInstall(plan, context)).committed).toBe(true);

    const yaml = read(inProject("harness.yaml"));
    expect(yaml).toContain("# mine");
    expect(yaml).toContain(`sha256: ${skills[0]!.digest}`);
    expect(read(inProject(".claude/skills/review/notes.md"))).toBe("﻿café\r\n");
    // codex and amp share one folder.
    expect(plan.folders.sort()).toEqual([".agents/skills/review", ".claude/skills/review"]);
    const home = context.home;
    class Sandboxed extends NodeFsProvider {
      override async homedir(): Promise<string> {
        return home;
      }
    }
    const compiled = await compile(yaml, ["claude-code"], new Sandboxed(context.cwd), { dryRun: true });
    expect(compiled.skippedPlugins).toEqual([]);
  });

  it("names a new profile after its folder", async () => {
    context = { ...context, cwd: join(root, "--My  Project--") };
    mkdirSync(context.cwd);
    await applyKitInstall(await planKitInstall(await prepared(skill("review")), context), context);
    expect(read(inProject("harness.yaml"))).toContain('name: "my-project"');
  });

  it("writes personal skills to each tool's global folder", async () => {
    context = { ...context, scope: "personal" };
    const skills = await prepared(skill("review"));
    await applyKitInstall(await planKitInstall(skills, context), context);
    expect(existsSync(join(context.home, ".harness/harness.yaml"))).toBe(true);
    expect(existsSync(join(context.home, ".claude/skills/review/SKILL.md"))).toBe(true);
    expect(existsSync(join(context.home, ".codex/skills/review/SKILL.md"))).toBe(true);
    expect(readdirSync(context.cwd)).toEqual([]);
  });

  it("changes nothing when added twice", async () => {
    const skills = await prepared(skill("review"));
    await applyKitInstall(await planKitInstall(skills, context), context);
    expect(await findKitConflicts(skills, context)).toEqual([]);
    expect((await planKitInstall(skills, context)).changes).toEqual([]);
  });

  it("reports what a new version would replace, then drops files it no longer has", async () => {
    await applyKitInstall(await planKitInstall(await prepared(skill("review", { "old.md": "old" })), context), context);
    const next = await prepared(skill("review"));
    const [conflict] = await findKitConflicts(next, context);
    expect(conflict!.replaces).toHaveLength(3);
    await applyKitInstall(await planKitInstall(next, context), context);
    expect(existsSync(inProject(".claude/skills/review/old.md"))).toBe(false);
    expect(read(inProject("harness.yaml")).match(/name: review/g)).toHaveLength(1);
  });

  it("reports a folder the user made themselves", async () => {
    mkdirSync(inProject(".claude/skills/review"), { recursive: true });
    writeFileSync(inProject(".claude/skills/review/SKILL.md"), "mine\n");
    const [conflict] = await findKitConflicts(await prepared(skill("review")), context);
    expect(conflict!.replaces).toEqual(["the folder .claude/skills/review"]);
  });

  it("restores every file when a write fails", async () => {
    const before = 'version: "1"\nmetadata:\n  name: demo\n  description: Demo\n';
    writeFileSync(inProject("harness.yaml"), before);
    const plan = await planKitInstall(await prepared(skill("review")), context);
    class Failing extends NodeFsProvider {
      override async renameFile(from: string, to: string): Promise<void> {
        if (to.endsWith("project/harness.yaml")) throw new Error("disk full");
        return super.renameFile(from, to);
      }
    }
    const result = await applyKitInstall(plan, context, new Failing(context.cwd));
    expect(result).toMatchObject({ committed: false, error: "disk full" });
    expect(read(inProject("harness.yaml"))).toBe(before);
    expect(existsSync(inProject(".claude"))).toBe(false);
  });

  it("does not let an @ in a folder name pass a folder allowlist", async () => {
    writeFileSync(
      inProject("harness.yaml"),
      'version: "1"\nmetadata:\n  name: demo\n  description: Demo\npolicy:\n  skills:\n    allowed-sources: ["acme/skills/skills/approved"]\n',
    );
    const skills = await prepared({ ...skill("approved"), path: "skills/approved@evil" });
    expect((await kitPolicyRefusals(skills, context)).size).toBe(1);
  });

  const legacy = 'version: "1"\nmetadata:\n  name: me\n  description: Me\npolicy:\n  skills:\n    denied-sources: ["acme/skills"]\n';

  it("applies the policy of a profile still at the legacy path", async () => {
    mkdirSync(join(context.home, ".claude"));
    writeFileSync(join(context.home, ".claude/harness.yaml"), legacy);
    expect((await kitPolicyRefusals(await prepared(skill("review")), context)).size).toBe(1);
  });

  it("does not create a personal profile that would hide a legacy one", async () => {
    context = { ...context, scope: "personal" };
    mkdirSync(join(context.home, ".claude"));
    writeFileSync(join(context.home, ".claude/harness.yaml"), legacy.split("policy:")[0]!);
    await expect(planKitInstall(await prepared(skill("review")), context)).rejects.toThrow(".claude/harness.yaml");
  });

  it("applies the profile's source policy", async () => {
    writeFileSync(
      inProject("harness.yaml"),
      'version: "1"\nmetadata:\n  name: demo\n  description: Demo\npolicy:\n  skills:\n    denied-sources: ["acme/skills"]\n',
    );
    const skills = await prepared(skill("review"));
    expect([...(await kitPolicyRefusals(skills, context)).keys()]).toEqual(["review"]);
    await expect(planKitInstall(skills, context)).rejects.toThrow("denied");
  });
});
