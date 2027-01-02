import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeFsProvider } from "../src/fs-node.js";
import { applyFileTransaction } from "../src/portability/transaction.js";
import type { HarnessResourceKind } from "../src/portability/types.js";
import type { SurfaceId } from "../src/surfaces/types.js";
import { createHomeTransactionRoot } from "../src/surfaces/write-scope.js";
import { planBulkCopy } from "../src/write/plan-bulk-copy.js";

const skill = (name: string, body = "Body") => `---\nname: ${name}\ndescription: d\n---\n${body}\n`;

let home: string;
let fs: NodeFsProvider;
const put = async (path: string, text: string) => {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await writeFile(join(home, path), text);
};
const read = (path: string) => readFile(join(home, path), "utf-8");
const plan = (keys: string[], to: SurfaceId[], includeUnconfirmed = false, from: SurfaceId = "claude-code") =>
  planBulkCopy(
    fs,
    {
      resources: keys.map((key) => {
        const [kind, name] = key.split(":") as [HarnessResourceKind, string];
        return { kind, name };
      }),
      from,
      to,
      includeUnconfirmed,
    },
    { projectRoot: null, homeRoot: home, platform: "darwin" },
  );
const outcomes = (result: Awaited<ReturnType<typeof plan>>) =>
  result.items.map((item) => `${item.request.name} ${item.request.to} ${item.outcome}`);
const paths = (result: Awaited<ReturnType<typeof plan>>) => result.changes.map((c) => c.path.slice(home.length + 1)).sort();

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "hk-bulk-"));
  fs = new NodeFsProvider(home);
  await put(".claude.json", JSON.stringify({ mcpServers: { one: { command: "one" }, two: { command: "two" } } }));
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("planBulkCopy", () => {
  it("puts several servers into one change per file, and applies them together", async () => {
    await put(".codex/config.toml", "# mine\nmodel = \"x\"\n");
    const result = await plan(["mcp-server:one", "mcp-server:two"], ["codex", "gemini"]);
    expect(outcomes(result)).toEqual(["one codex copy", "one gemini copy", "two codex copy", "two gemini copy"]);
    expect(paths(result)).toEqual([".codex/config.toml", ".gemini/settings.json"]);
    // The preimage is the file on disk, not the first copy's result.
    expect(result.changes.find((c) => c.path.endsWith("config.toml"))!.before).toBe("# mine\nmodel = \"x\"\n");

    const applied = await applyFileTransaction(
      result.changes.map((c) => ({ root: "home" as const, path: c.path.slice(home.length + 1), before: c.before, after: c.after })),
      { fs, timestamp: "t", roots: { home: createHomeTransactionRoot(home, "darwin") } },
    );
    expect(applied.committed).toBe(true);
    const toml = await read(".codex/config.toml");
    expect(toml).toContain("# mine");
    expect(toml).toContain("[mcp_servers.one]");
    expect(toml).toContain("[mcp_servers.two]");
    expect(Object.keys(JSON.parse(await read(".gemini/settings.json")).mcpServers)).toEqual(["one", "two"]);
  });

  it("writes a folder two tools share once, and tells that from content that was there before", async () => {
    await put(".claude/skills/a/SKILL.md", skill("a"));
    await put(".claude/skills/b/SKILL.md", skill("b"));
    await put(".agents/skills/b/SKILL.md", skill("b"));
    const result = await plan(["skill:a", "skill:b"], ["codex", "pi"]);
    expect(outcomes(result)).toEqual(["a codex copy", "a pi shared", "b codex same", "b pi same"]);
    expect(paths(result)).toEqual([".agents/skills/a/SKILL.md"]);
  });

  it("leaves out a copy that replaces a different version until asked", async () => {
    await put(".gemini/settings.json", JSON.stringify({ mcpServers: { one: { command: "mine" } } }));
    const first = await plan(["mcp-server:one", "mcp-server:two"], ["gemini"]);
    expect(outcomes(first)).toEqual(["one gemini needs-confirmation", "two gemini copy"]);
    expect(JSON.parse(first.changes[0]!.after!).mcpServers.one.command).toBe("mine");
    const second = await plan(["mcp-server:one", "mcp-server:two"], ["gemini"], true);
    expect(outcomes(second)).toEqual(["one gemini copy", "two gemini copy"]);
    expect(JSON.parse(second.changes[0]!.after!).mcpServers.one.command).toBe("one");
  });

  it("reports what cannot be copied and still plans the rest", async () => {
    await put(".claude/skills/a/SKILL.md", skill("a"));
    await put("elsewhere/x", "x");
    await mkdir(join(home, ".agents"), { recursive: true });
    await symlink(join(home, "elsewhere"), join(home, ".agents/skills"));
    const result = await plan(["skill:a", "skill:missing", "mcp-server:one"], ["codex", "claude-code"]);
    expect(outcomes(result)).toEqual(["a codex refused", "missing codex refused", "one codex copy"]);
    expect(result.items[0]!.plan.reason).toContain("is a link");
    expect(paths(result)).toEqual([".codex/config.toml"]);
  });

  it("names what a skill's folder holds besides the SKILL.md it copies", async () => {
    await put(".claude/skills/a/SKILL.md", skill("a"));
    await put(".claude/skills/a/scripts/run.sh", "x");
    const result = await plan(["skill:a"], ["pi"]);
    expect(result.items[0]).toMatchObject({ outcome: "copy", plan: { leavesOut: ["scripts"], requiresConfirmation: false } });
  });

  it("writes nothing while planning", async () => {
    await put(".claude/skills/a/SKILL.md", skill("a"));
    await plan(["skill:a", "mcp-server:one"], ["codex", "gemini"]);
    expect(await fs.exists(join(home, ".agents"))).toBe(false);
    expect(await fs.exists(join(home, ".codex"))).toBe(false);
  });
});
