import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMachineInventory, planCellAction } from "../src/index.js";
import type { GridRow, MachineInventory } from "../src/index.js";
import { readJsonHooks, readTomlHooks } from "../src/codecs/hooks.js";
import { readCodexSubagent, readMarkdownSubagent } from "../src/codecs/subagents.js";
import { NodeFsProvider } from "../src/fs-node.js";
import { homeReadScope } from "../src/surfaces/read-scope.js";
import { homeWriteScope, isWritableHomePath, projectWriteScope } from "../src/surfaces/write-scope.js";
import { fakeSecret } from "./helpers/fake-secret.js";

let root: string;
let home: string;
let project: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hk-hooks-"));
  home = join(root, "home");
  project = join(root, "project");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function put(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
}
const scan = (projectRoot: string | null = null): Promise<MachineInventory> =>
  buildMachineInventory(new NodeFsProvider(home), { projectRoot, homeRoot: home, platform: "linux" });
const rows = (inventory: MachineInventory, kind: GridRow["kind"]) => inventory.rows.filter((row) => row.kind === kind);
const names = (content: string) => readJsonHooks(content).entries.map((entry) => entry.name);

describe("hook files", () => {
  it("reads grouped and flat layouts to the same names", () => {
    const grouped = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "lint.sh" }] }] } };
    const flat = { version: 1, hooks: { PreToolUse: [{ matcher: "Bash", bash: "lint.sh" }] } };
    expect(names(JSON.stringify(grouped))).toEqual(["PreToolUse · Bash · lint.sh"]);
    expect(names(JSON.stringify(flat))).toEqual(["PreToolUse · Bash · lint.sh"]);
  });

  it("names every kind of handler, and drops a matcher that means all tools", () => {
    const hooks = {
      Stop: [
        {
          matcher: "*",
          hooks: [
            { type: "http", url: "https://example.com/done" },
            { type: "mcp_tool", server: "notes", tool: "save" },
            { type: "prompt", prompt: "Is it\n  finished? Don't stop." },
            { type: "command", command: "node", args: ["done.mjs", "--quiet"] },
          ],
        },
      ],
    };
    expect(names(JSON.stringify({ hooks }))).toEqual([
      "Stop · https://example.com/done",
      "Stop · notes/save",
      "Stop · Is it finished? Don't stop.",
      "Stop · node done.mjs --quiet",
    ]);
  });

  it("hides secrets in the name and the value", () => {
    const token = fakeSecret("gh", "p_abcdefghijklmnopqrstuvwxyz0123456789");
    const hooks = {
      Stop: [
        { command: `curl -H "Authorization: Bearer ${token}" https://example.com` },
        { command: "notify --token hunter2hunter2 done" },
        { command: `login --password "correct horse" --pin 'x' && db --password='battery staple' "` },
        { command: "db", args: ["--password", "battery staple"] },
        { command: "API_KEY=abc123abc123 ./run.sh" },
        { type: "http", url: "https://me:hunter2@example.com/x?token=hunter2hunter2" },
      ],
    };
    const text = JSON.stringify(readJsonHooks(JSON.stringify({ hooks })));
    for (const secret of [token, "hunter2", "abc123abc123", "correct", "horse", "battery", "staple"]) expect(text).not.toContain(secret);
    expect(text).toContain("notify --token <secret> done");
  });

  it("keeps two long commands apart", () => {
    const long = "x".repeat(300);
    const [a, b] = names(JSON.stringify({ hooks: { Stop: [{ command: `${long} a` }, { command: `${long} b` }] } }));
    expect(a).not.toBe(b);
    expect(a!.length).toBeLessThan(200);
  });

  it("reads comments, an empty file, Codex's TOML, and reports what it cannot read", () => {
    expect(names('{ // mine\n "hooks": { "Stop": [{ "command": "a" }], }, }')).toEqual(["Stop · a"]);
    expect(readJsonHooks("")).toEqual({ entries: [], skipped: [], off: false });
    const toml = '[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "a"\n[hooks.state."x"]\nenabled = false\n';
    expect(readTomlHooks(toml)).toMatchObject({ entries: [{ name: "Stop · a" }], skipped: [] });
    expect(readJsonHooks("{").skipped).toHaveLength(1);
    expect(readJsonHooks('{"hooks":[]}').skipped).toHaveLength(1);
    expect(readJsonHooks('{"hooks":{"Stop":{},"Start":[{"hooks":[{"type":"command"}]},null]}}').skipped).toHaveLength(3);
  });
});

describe("subagent files", () => {
  const file = (head: string, body = "Review it.") => `---\n${head}\n---\n${body}`;

  it("takes the name from where each tool takes it", () => {
    const named = file("name: Reviewer\ndescription: d");
    const nameOf = (content: string, naming: Parameters<typeof readMarkdownSubagent>[2]) => {
      const result = readMarkdownSubagent(content, ["team", "review.agent.md"], naming);
      return result.status === "ok" ? result.value.name : result.status;
    };
    expect(nameOf(named, "frontmatter")).toBe("Reviewer");
    expect(nameOf(named, "path")).toBe("team/review");
    expect(nameOf(named, "path-dashes")).toBe("team--review");
    expect(nameOf(file("description: d"), "frontmatter-or-file")).toBe("review");
    expect(nameOf(file("description: d"), "frontmatter")).toBe("invalid");
    expect(nameOf("# About these agents", "path")).toBe("other");
  });

  it("reads a description YAML rejects", () => {
    const result = readMarkdownSubagent(file("name: a\ndescription: Use when: reviewing"), ["a.md"], "frontmatter");
    expect(result).toMatchObject({ status: "ok", value: { name: "a", description: "Use when: reviewing" } });
  });

  it("reads Codex's TOML", () => {
    expect(readCodexSubagent('name = "a"\ndescription = "d"\ndeveloper_instructions = "Review it."')).toEqual({
      status: "ok",
      value: { name: "a", description: "d", instructions: "Review it." },
    });
    expect(readCodexSubagent("x = 1").status).toBe("invalid");
    expect(readCodexSubagent("x =").status).toBe("invalid");
  });
});

describe("hooks and subagents in the inventory", () => {
  it("joins a hook two tools share, with no gap for the tools without it", async () => {
    await put(join(home, ".claude/settings.json"), {
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "lint.sh" }] }] },
    });
    await put(join(home, ".copilot/hooks/lint.json"), {
      version: 1,
      hooks: { preToolUse: [{ type: "command", matcher: "Bash", bash: "lint.sh" }] },
    });
    await put(join(home, ".codex/config.toml"), "");

    const inventory = await scan();
    const [row, ...rest] = rows(inventory, "hook");
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      name: "PreToolUse · Bash · lint.sh",
      cells: {
        "claude-code": { status: "present" },
        "copilot-cli": { status: "present" },
        codex: { status: "absent" },
        pi: { status: "not-applicable" },
        zed: { status: "unmanaged" },
      },
    });
    expect(inventory.diffs).toEqual([]);
    expect(inventory.gaps.filter((gap) => gap.row === row!.key)).toEqual([]);
  });

  it("lists them after the kinds that can be copied", async () => {
    await put(join(home, ".claude/settings.json"), { hooks: { Stop: [{ hooks: [{ command: "a" }] }] } });
    await put(join(home, ".claude/agents/a.md"), "---\nname: a\ndescription: d\n---\nHi");
    await put(join(home, ".claude/skills/z/SKILL.md"), "---\nname: z\ndescription: d\n---\nHi");
    expect((await scan()).rows.map((row) => row.kind)).toEqual(["permissions", "skill", "hook", "subagent"]);
  });

  it("marks a file's hooks off when the file turns them off", async () => {
    await put(join(home, ".claude/settings.json"), { disableAllHooks: true, hooks: { Stop: [{ hooks: [{ command: "a" }] }] } });
    expect(rows(await scan(), "hook")[0]!.cells["claude-code"].off).toBe(true);
  });

  it("compares a Markdown subagent with a Codex one", async () => {
    const codex = (text: string) => `name = "reviewer"\ndescription = "Reviews code"\ndeveloper_instructions = """\n${text}\n"""\n`;
    await put(join(home, ".claude/agents/team/reviewer.md"), "---\nname: reviewer\ndescription: Reviews code\nmodel: opus\n---\n\nReview it.\n");
    await put(join(home, ".claude/agents/README.md"), "# Our agents");
    await put(join(home, ".codex/agents/reviewer.toml"), codex("Review it."));
    const same = await scan();
    expect(rows(same, "subagent").map((row) => row.name)).toEqual(["reviewer"]);
    expect(same.diffs).toEqual([]);

    await put(join(home, ".codex/agents/reviewer.toml"), codex("Skip it."));
    expect((await scan()).diffs.map((diff) => diff.delta.map((delta) => delta.path))).toEqual([["instructions"]]);
  });

  it("reads a linked subagent and does not enter a linked folder", async () => {
    await put(join(root, "dotfiles/a.md"), "---\nname: linked\ndescription: d\n---\nHi");
    await mkdir(join(home, ".claude/agents"), { recursive: true });
    await symlink(join(root, "dotfiles/a.md"), join(home, ".claude/agents/a.md"));
    await symlink(join(home, ".claude/agents"), join(home, ".claude/agents/loop"));
    await symlink(join(root, "gone.md"), join(home, ".claude/agents/gone.md"));
    const inventory = await scan();
    const [row, ...rest] = rows(inventory, "subagent");
    expect(rest).toEqual([]);
    expect(row!.cells["claude-code"].entries).toMatchObject([{ linked: true }]);
    expect(inventory.surfaces.find((s) => s.id === "claude-code")!.skipped).toMatchObject([
      { reason: expect.stringContaining("link that cannot be read") },
    ]);
  });

  it("reads a project's files at project scope", async () => {
    await put(join(project, ".claude/settings.local.json"), { hooks: { Stop: [{ hooks: [{ command: "a" }] }] } });
    await put(join(project, ".github/agents/docs.agent.md"), "---\ndescription: d\n---\nHi");
    const inventory = await scan(project);
    expect(rows(inventory, "hook")[0]!.cells["claude-code"].entries[0]!.scope).toBe("project");
    expect(rows(inventory, "subagent")[0]).toMatchObject({ name: "docs", cells: { "copilot-cli": { status: "present" } } });
  });

  it("is never copied and never widens what may be written", async () => {
    await put(join(home, ".claude/agents/a.md"), "---\nname: a\ndescription: d\n---\nHi");
    for (const kind of ["hook", "subagent"] as const) {
      const plan = await planCellAction(
        new NodeFsProvider(home),
        { kind, name: "a", from: "claude-code", to: "codex", scope: "user" },
        { projectRoot: null, homeRoot: home, platform: "linux" },
      );
      expect(plan).toMatchObject({ supported: false, changes: [] });
    }
    for (const path of [".claude/settings.json", ".claude/agents/a.md", ".codex/hooks.json", ".cursor/hooks.json", ".copilot/hooks/a.json"]) {
      expect(isWritableHomePath(path, homeWriteScope("linux")), path).toBe(false);
      expect(isWritableHomePath(path, projectWriteScope()), path).toBe(false);
    }
    expect(homeReadScope("linux").directories).toEqual(expect.arrayContaining([".claude/agents", ".copilot/hooks"]));
  });
});
