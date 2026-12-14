import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkbox, confirm, select } from "@inquirer/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndex, skill, type FakeSkill } from "../../../../packages/core/__tests__/kit/fake-index.js";
import { addCommand, type AddFlags } from "../../src/commands/add.js";

vi.mock("@inquirer/prompts", () => ({ confirm: vi.fn(), select: vi.fn(), checkbox: vi.fn() }));

let root: string;
let cwd: string;
let home: string;
let output: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "add-"));
  cwd = join(root, "project");
  home = join(root, "home");
  mkdirSync(cwd);
  mkdirSync(home);
  output = [];
  const record = (...parts: unknown[]) => void output.push(parts.join(" "));
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(confirm).mockReset();
  process.exitCode = undefined;
  rmSync(root, { recursive: true, force: true });
});

const answer = (...answers: boolean[]) => {
  for (const value of answers) vi.mocked(confirm).mockResolvedValueOnce(value);
};
const text = () => output.join("\n");
const written = () => readdirSync(cwd);

async function add(
  skills: FakeSkill[],
  flags: AddFlags,
  { interactive = true, blocked = [] as string[] } = {},
) {
  const index = fakeIndex(skills, { blocked });
  const references = skills.map((item) => {
    const { itemId, digest } = index.ref(item);
    return `${itemId}@${digest}`;
  });
  await addCommand(references, flags, { interactive, cwd, home, prepare: index.options });
}

const flags: AddFlags = { project: true, target: "claude-code", yes: true };

describe("harness-kit add", () => {
  it("writes without a terminal when every answer is a flag", async () => {
    await add([skill("review")], flags, { interactive: false });
    expect(process.exitCode).toBeUndefined();
    expect(readFileSync(join(cwd, "harness.yaml"), "utf-8")).toContain("name: review");
    expect(existsSync(join(cwd, ".claude/skills/review/SKILL.md"))).toBe(true);
  });

  it.each([
    ["no scope (K-9)", { target: "claude-code", yes: true }],
    ["no --yes", { project: true, target: "claude-code" }],
    ["no --target", { project: true, yes: true }],
  ])("writes nothing without a terminal and %s", async (_label, incomplete) => {
    await add([skill("review")], incomplete, { interactive: false });
    expect(process.exitCode).toBe(1);
    expect(written()).toEqual([]);
  });

  it("rejects a bad reference before asking the index", async () => {
    await addCommand(["gh:acme/skills@nope"], flags, { interactive: false, cwd, home });
    expect(process.exitCode).toBe(1);
    expect(written()).toEqual([]);
  });

  it("shows each item, then asks for scope, tools and the write (K-7, K-8, K-11)", async () => {
    vi.mocked(select).mockResolvedValue("project");
    vi.mocked(checkbox).mockResolvedValue(["claude-code"]);
    answer(false);
    await add([skill("review")], {});
    expect(select).toHaveBeenCalled();
    expect(text()).toContain("network found");
    expect(text()).toContain("Nothing was written.");
    expect(written()).toEqual([]);
  });

  it("asks before continuing past a refused item (K-10)", async () => {
    const skills = [skill("review"), skill("deploy")];
    answer(false);
    await add(skills, flags, { blocked: ["gh:acme/skills/skills/deploy"] });
    expect(text()).toContain("blocklist: malware");
    expect(written()).toEqual([]);

    answer(true);
    await add(skills, flags, { blocked: ["gh:acme/skills/skills/deploy"] });
    expect(readdirSync(join(cwd, ".claude/skills"))).toEqual(["review"]);
  });

  it("writes nothing without a terminal when an item is refused", async () => {
    await add([skill("review"), skill("deploy")], flags, { interactive: false, blocked: ["gh:acme/skills/skills/deploy"] });
    expect(process.exitCode).toBe(1);
    expect(written()).toEqual([]);
  });

  it("rejects one item named at two versions", async () => {
    const id = "gh:acme/skills/skills/review";
    await addCommand([`${id}@${"a".repeat(32)}`, `${id}@${"b".repeat(32)}`], flags, { interactive: false, cwd, home });
    expect(text()).toContain("two versions");
    expect(written()).toEqual([]);
  });

  it("reports a failure without passing control characters to the terminal", async () => {
    writeFileSync(join(cwd, "harness.yaml"), "\u001b]0;x\u0007: [");
    await add([skill("review")], flags, { interactive: false });
    expect(process.exitCode).toBe(1);
    expect(text()).not.toMatch(/\u001b\]0|\u0007/);
  });

  it("does not replace anything without being asked, even with --yes (K-12)", async () => {
    mkdirSync(join(cwd, ".claude/skills/review"), { recursive: true });
    writeFileSync(join(cwd, ".claude/skills/review/SKILL.md"), "mine\n");
    await add([skill("review")], flags, { interactive: false });
    expect(process.exitCode).toBe(1);

    answer(false);
    await add([skill("review")], flags);
    expect(readFileSync(join(cwd, ".claude/skills/review/SKILL.md"), "utf-8")).toBe("mine\n");
    expect(existsSync(join(cwd, "harness.yaml"))).toBe(false);
  });
});
