import { describe, expect, it } from "vitest";
import { observeMachine } from "../src/observe/machine-inventory.js";
import { applyCellAction } from "../src/write/apply-cell-action.js";
import { planOffSwitch } from "../src/write/plan-off-switch.js";
import type { OffSwitchRequest } from "../src/write/plan-off-switch.js";
import { createHomeTransactionRoot } from "../src/surfaces/write-scope.js";
import type { SurfaceId } from "../src/surfaces/types.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const HOME = "/home/user";
const OPTS = { projectRoot: null, homeRoot: HOME, platform: "darwin" as const };
const ALL: SurfaceId[] = ["claude-code", "codex", "grok-build", "opencode", "gemini", "copilot-cli", "goose", "pi"];
const SKILL = "---\nname: demo\ndescription: d\n---\nBody\n";
const OFF_FILE = `${HOME}/.harness/off/servers.json`;

const machine = (files: Record<string, string>) =>
  new MockFsProvider(Object.fromEntries(Object.entries(files).map(([path, text]) => [`${HOME}/${path}`, text])), HOME, HOME);

const ask = (surface: SurfaceId, kind: OffSwitchRequest["kind"], on: boolean, detected = ALL, name = "demo") =>
  ({ surface, kind, on, detected, name }) satisfies OffSwitchRequest;

async function flip(fs: MockFsProvider, request: OffSwitchRequest, at = request.on ? "t2" : "t1") {
  const plan = await planOffSwitch(fs, request, OPTS);
  expect(plan.reason).toBeUndefined();
  expect(plan.noop).toBe(false);
  await applyCellAction(
    plan,
    { fs, timestamp: at, roots: { home: createHomeTransactionRoot(HOME, "darwin", undefined, { offSwitch: true }) } },
    { homeRoot: HOME },
  );
  return plan;
}

async function cell(fs: MockFsProvider, surface: SurfaceId, kind: string, name = "demo") {
  const { inventory } = await observeMachine(fs, OPTS);
  return inventory.rows.find((row) => row.key === `${kind}:${name}`)?.cells[surface];
}

/** Off marks the cell and keeps it; on restores the exact text. */
async function roundTrip(files: Record<string, string>, surface: SurfaceId, kind: OffSwitchRequest["kind"]) {
  const fs = machine(files);
  const before = await cell(fs, surface, kind);
  expect(before).toMatchObject({ status: "present" });
  expect(before?.off).toBeUndefined();
  const plan = await flip(fs, ask(surface, kind, false));
  const off = await cell(fs, surface, kind);
  expect(off).toMatchObject({ status: "present", off: true });
  // Off is a state, not different content: it must not read as "differs".
  expect(off?.effectiveDigest).toBe(before?.effectiveDigest);
  const offFiles = Object.fromEntries(
    await Promise.all(Object.keys(files).map(async (p) => [p, (await fs.exists(`${HOME}/${p}`)) ? await fs.readFile(`${HOME}/${p}`) : null])),
  );
  await flip(fs, ask(surface, kind, true));
  const on = await cell(fs, surface, kind);
  expect(on?.off).toBeUndefined();
  expect(on?.effectiveDigest).toBe(before?.effectiveDigest);
  return { fs, plan, offFiles };
}

describe("switching a skill off and on", () => {
  it("uses Claude Code's skillOverrides and touches no other setting", async () => {
    const settings = '{\n  "hooks": { "Stop": [] },\n  "skillOverrides": { "other": "name-only" }\n}\n';
    const { fs, plan, offFiles } = await roundTrip(
      { ".claude/settings.json": settings, ".claude/skills/demo/SKILL.md": SKILL },
      "claude-code",
      "skill",
    );
    expect(plan.how).toBe("setting");
    expect(JSON.parse(offFiles[".claude/settings.json"]!)).toEqual({
      hooks: { Stop: [] },
      skillOverrides: { other: "name-only", demo: "off" },
    });
    expect(JSON.parse(await fs.readFile(`${HOME}/.claude/settings.json`))).toEqual(JSON.parse(settings));
  });

  it("covers both names when a Claude Code skill's folder and name differ", async () => {
    const fs = machine({ ".claude/skills/folder/SKILL.md": SKILL });
    const plan = await planOffSwitch(fs, ask("claude-code", "skill", false), OPTS);
    expect(JSON.parse(plan.changes[0]!.after!)).toEqual({ skillOverrides: { folder: "off", demo: "off" } });
  });

  it("will not rewrite Claude Code settings that hold comments", async () => {
    const fs = machine({ ".claude/settings.json": "{\n  // mine\n}\n", ".claude/skills/demo/SKILL.md": SKILL });
    const plan = await planOffSwitch(fs, ask("claude-code", "skill", false), OPTS);
    expect(plan).toMatchObject({ supported: false, changes: [] });
    expect(plan.reason).toContain("comments");
  });

  it("adds and removes one Codex rule, keeping the rest of config.toml", async () => {
    const toml =
      '# mine\nmodel = "x"\n\n[[skills.config]]\npath = "/other/SKILL.md"\nenabled = false\n\n# servers\n[mcp_servers.a]\ncommand = "a"\n';
    const { fs, offFiles } = await roundTrip({ ".codex/config.toml": toml, ".agents/skills/demo/SKILL.md": SKILL }, "codex", "skill");
    expect(offFiles[".codex/config.toml"]).toBe(
      `${toml}\n[[skills.config]]\npath = "${HOME}/.agents/skills/demo/SKILL.md"\nenabled = false\n`,
    );
    const back = await fs.readFile(`${HOME}/.codex/config.toml`);
    expect(back.trimEnd()).toBe(toml.trimEnd());
  });

  it("says so when Codex has the skill off by a rule it will not edit", async () => {
    const fs = machine({
      ".codex/config.toml": '[[skills.config]]\nname = "demo"\nenabled = false\n',
      ".agents/skills/demo/SKILL.md": SKILL,
    });
    expect((await cell(fs, "codex", "skill"))?.off).toBe(true);
    expect(await planOffSwitch(fs, ask("codex", "skill", true), OPTS)).toMatchObject({ supported: false });
  });

  it("uses the name lists of Copilot CLI and Gemini CLI", async () => {
    const copilot = await roundTrip({ ".copilot/skills/demo/SKILL.md": SKILL }, "copilot-cli", "skill");
    expect(JSON.parse(await copilot.fs.readFile(`${HOME}/.copilot/settings.json`))).toEqual({});
    const gemini = await roundTrip(
      { ".gemini/settings.json": '{ "skills": { "disabled": ["x"] } }', ".gemini/skills/demo/SKILL.md": SKILL },
      "gemini",
      "skill",
    );
    expect(JSON.parse(gemini.offFiles[".gemini/settings.json"]!)).toEqual({ skills: { disabled: ["x", "demo"] } });
  });

  it("renames SKILL.md for a tool with no setting", async () => {
    const { plan, fs } = await roundTrip({ ".cursor/skills/demo/SKILL.md": SKILL }, "grok-build", "skill");
    expect(plan.how).toBe("rename");
    expect(await fs.readFile(`${HOME}/.cursor/skills/demo/SKILL.md`)).toBe(SKILL);
    expect(await fs.exists(`${HOME}/.cursor/skills/demo/SKILL.md.off`)).toBe(false);
  });

  it("refuses to rename a copy another tool here reads, and allows it when none does", async () => {
    const files = { ".agents/skills/demo/SKILL.md": SKILL };
    const shared = await planOffSwitch(machine(files), ask("grok-build", "skill", false), OPTS);
    expect(shared.supported).toBe(false);
    expect(shared.reason).toContain("OpenAI Codex");
    const alone = await planOffSwitch(machine(files), ask("grok-build", "skill", false, ["grok-build"]), OPTS);
    expect(alone.supported).toBe(true);
  });
});

describe("switching an MCP server off and on", () => {
  it("sets one line in Codex's own table", async () => {
    const toml = '# c\n[mcp_servers.demo]\ncommand = "x" # keep\n\n[mcp_servers.demo.env]\nA = "1"\n';
    const { offFiles } = await roundTrip({ ".codex/config.toml": toml }, "codex", "mcp-server");
    expect(offFiles[".codex/config.toml"]).toBe(toml.replace("[mcp_servers.demo]\n", "[mcp_servers.demo]\nenabled = false\n"));
  });

  it("uses the switch in the entry where the tool has one", async () => {
    const open = await roundTrip(
      { ".config/opencode/opencode.json": '{\n  // note\n  "mcp": { "demo": { "type": "local", "command": ["x"] } }\n}\n' },
      "opencode",
      "mcp-server",
    );
    expect(open.offFiles[".config/opencode/opencode.json"]).toContain("// note");
    expect(open.offFiles[".config/opencode/opencode.json"]).toMatch(/"enabled": false/);
    const goose = await roundTrip(
      { ".config/goose/config.yaml": "extensions:\n  demo:\n    type: stdio\n    cmd: x\n    enabled: true\n    name: demo\n" },
      "goose",
      "mcp-server",
    );
    expect(goose.offFiles[".config/goose/config.yaml"]).toContain("enabled: false");
  });

  it("sets an entry aside for a tool with no switch, and restores every field", async () => {
    const entry = { command: "x", env: { TOKEN_NAME: "v" }, oauth: { custom: [1] } };
    const file = JSON.stringify({ numStartups: 3, mcpServers: { demo: entry, other: { command: "o" } } }, null, 2);
    const { fs, plan, offFiles } = await roundTrip({ ".claude.json": file }, "claude-code", "mcp-server");
    expect(plan.how).toBe("set-aside");
    // The kept copy is written before the entry is removed.
    expect(plan.changes.map((c) => c.path)).toEqual([OFF_FILE, `${HOME}/.claude.json`]);
    expect(JSON.parse(offFiles[".claude.json"]!)).toEqual({ numStartups: 3, mcpServers: { other: { command: "o" } } });
    expect(JSON.parse(await fs.readFile(`${HOME}/.claude.json`)).mcpServers.demo).toEqual(entry);
    expect(JSON.parse(await fs.readFile(OFF_FILE)).servers).toEqual([]);
  });

  it("keeps the same server apart per tool", async () => {
    const fs = machine({
      ".claude.json": '{"mcpServers":{"demo":{"command":"a"}}}',
      ".cursor/mcp.json": '{"mcpServers":{"demo":{"command":"b"}}}',
    });
    await flip(fs, ask("claude-code", "mcp-server", false), "t1");
    expect((await cell(fs, "grok-build", "mcp-server"))?.off).toBeUndefined();
    await flip(fs, ask("grok-build", "mcp-server", false), "t2");
    await flip(fs, ask("claude-code", "mcp-server", true), "t3");
    expect(JSON.parse(await fs.readFile(`${HOME}/.claude.json`)).mcpServers.demo.command).toBe("a");
    expect((await cell(fs, "grok-build", "mcp-server"))?.off).toBe(true);
  });

  it("does not overwrite a server added again under the same name", async () => {
    const fs = machine({ ".claude.json": '{"mcpServers":{"demo":{"command":"a"}}}' });
    await flip(fs, ask("claude-code", "mcp-server", false));
    await fs.writeFile(`${HOME}/.claude.json`, '{"mcpServers":{"demo":{"command":"new"}}}');
    expect((await cell(fs, "claude-code", "mcp-server"))?.off).toBeUndefined();
    expect(await planOffSwitch(fs, ask("claude-code", "mcp-server", true), OPTS)).toMatchObject({ noop: true, changes: [] });
  });

  it("offers no gap for a server that is off everywhere", async () => {
    const fs = machine({ ".claude.json": '{"mcpServers":{"demo":{"command":"a"}}}', ".cursor/mcp.json": "{}" });
    expect((await observeMachine(fs, OPTS)).inventory.gaps).toHaveLength(1);
    await flip(fs, ask("claude-code", "mcp-server", false));
    expect((await observeMachine(fs, OPTS)).inventory.gaps).toHaveLength(0);
  });

  it("refuses when the kept entries cannot be read, rather than losing them", async () => {
    const fs = machine({ ".claude.json": '{"mcpServers":{"demo":{"command":"a"}}}', ".harness/off/servers.json": "{oops" });
    expect(await planOffSwitch(fs, ask("claude-code", "mcp-server", false), OPTS)).toMatchObject({ supported: false, changes: [] });
  });
});
