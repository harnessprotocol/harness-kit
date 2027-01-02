import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeFsProvider } from "../src/fs-node.js";
import { observeMachine } from "../src/observe/machine-inventory.js";
import { applyCellAction } from "../src/write/apply-cell-action.js";
import { planCellAction } from "../src/write/plan-cell-action.js";
import { planOffSwitch } from "../src/write/plan-off-switch.js";
import { createHomeTransactionRoot } from "../src/surfaces/write-scope.js";
import type { SurfaceId } from "../src/surfaces/types.js";

const SKILL = "---\nname: demo\ndescription: d\n---\nBody\n";

let home: string;
let fs: NodeFsProvider;
const opts = () => ({ projectRoot: null, homeRoot: home, platform: "darwin" as const });
const put = async (path: string, text: string) => {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await writeFile(join(home, path), text);
};
const link = async (path: string, to: string) => {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await symlink(join(home, to), join(home, path));
};
const observe = async () => (await observeMachine(fs, opts())).inventory;
const off = (surface: SurfaceId, detected: SurfaceId[], on = false) =>
  planOffSwitch(fs, { kind: "skill", name: "demo", surface, on, detected }, opts());

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "hk-links-"));
  fs = new NodeFsProvider(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("a skill installed as a link", () => {
  it("is in the grid, marked as a link", async () => {
    await put(".agents/skills/demo/SKILL.md", SKILL);
    await link(".claude/skills/demo", ".agents/skills/demo");
    const row = (await observe()).rows.find((r) => r.key === "skill:demo")!;
    expect(row.cells["claude-code"]).toMatchObject({ status: "present", entries: [{ linked: true }] });
    expect(row.cells.codex.entries[0]!.linked).toBeUndefined();
    expect(row.cells["claude-code"].effectiveDigest).toBe(row.cells.codex.effectiveDigest);
  });

  it("is reported when the link is broken, and a link to a file is not a skill", async () => {
    await link(".claude/skills/gone", ".agents/skills/gone");
    const inventory = await observe();
    expect(inventory.rows).toEqual([]);
    expect(inventory.surfaces.find((s) => s.id === "claude-code")!.skipped).toEqual([
      { file: join(home, ".claude/skills/gone"), reason: expect.stringContaining("is a link") },
    ]);
  });

  it("is turned off by the tool's setting, leaving the link and its folder alone", async () => {
    await put(".agents/skills/demo/SKILL.md", SKILL);
    await link(".claude/skills/demo", ".agents/skills/demo");
    const plan = await off("claude-code", ["claude-code", "codex"]);
    expect(plan).toMatchObject({ supported: true, how: "setting", file: ".claude/settings.json" });
    await applyCellAction(
      plan,
      { fs, timestamp: "t1", roots: { home: createHomeTransactionRoot(home, "darwin", undefined, { offSwitch: true }) } },
      { homeRoot: home },
    );
    const row = (await observe()).rows.find((r) => r.key === "skill:demo")!;
    expect(row.cells["claude-code"].off).toBe(true);
    expect(row.cells.codex.off).toBeUndefined();
    expect((await lstat(join(home, ".claude/skills/demo"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(home, ".agents/skills/demo/SKILL.md"), "utf8")).toBe(SKILL);
  });

  it("is not renamed through the link for a tool with no setting", async () => {
    await put("elsewhere/demo/SKILL.md", SKILL);
    await link(".kiro/skills/demo", "elsewhere/demo");
    const plan = await off("kiro", ["kiro"]);
    expect(plan).toMatchObject({ supported: false, changes: [] });
    expect(plan.reason).toContain("its copy is a link");
  });

  it("stops the real folder being renamed while another tool links to it", async () => {
    await put(".kiro/skills/demo/SKILL.md", SKILL);
    expect(await off("kiro", ["kiro", "claude-code"])).toMatchObject({ supported: true, how: "rename" });
    await link(".claude/skills/demo", ".kiro/skills/demo");
    const plan = await off("kiro", ["kiro", "claude-code"]);
    expect(plan.supported).toBe(false);
    expect(plan.reason).toContain("Claude Code has a link to the same skill");
    // A tool that is not in use here does not count.
    expect((await off("kiro", ["kiro"])).supported).toBe(true);
  });

  it("is never overwritten by a copy, and can be copied from", async () => {
    await put(".agents/skills/demo/SKILL.md", SKILL);
    await link(".claude/skills/demo", ".agents/skills/demo");
    await put(".kiro/skills/demo/SKILL.md", SKILL.replace("Body", "Other"));
    const request = { kind: "skill" as const, name: "demo", scope: "user" as const };
    const into = await planCellAction(fs, { ...request, from: "kiro", to: "claude-code" }, opts());
    expect(into).toMatchObject({ supported: false, changes: [] });
    expect(into.reason).toContain("~/.claude/skills/demo is a link");
    const from = await planCellAction(fs, { ...request, from: "claude-code", to: "kiro" }, opts());
    expect(from).toMatchObject({ supported: true, requiresConfirmation: true });
  });
});

it("refuses a switch whose settings file is a link", async () => {
  await put(".claude/skills/demo/SKILL.md", SKILL);
  await put("dotfiles/settings.json", "{}");
  await link(".claude/settings.json", "dotfiles/settings.json");
  const plan = await off("claude-code", ["claude-code"]);
  expect(plan.supported).toBe(false);
  expect(plan.reason).toContain("~/.claude/settings.json is a link");
});
