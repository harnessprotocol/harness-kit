import { mkdtemp, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureCommand } from "../src/commands/capture.js";
import { applyCommand } from "../src/commands/apply.js";
import { rollbackCommand } from "../src/commands/rollback.js";
import { skillsPromoteCommand } from "../src/commands/skills.js";
import { buildReconciliationContext, parseTargets } from "../src/commands/portability-common.js";
import { NodeFsProvider } from "@harness-kit/core/node";
import { checkCompiled, computeFileHash, digestValue, TARGETS } from "@harness-kit/core";
import type { HarnessConfig } from "@harness-kit/core";
import { syncOrganizationRollout } from "../src/commands/org-rollout.js";

describe.sequential("portability CLI workflows", () => {
  let root: string;
  let project: string;
  let home: string;
  let originalCwd: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "harness-portability-"));
    project = join(root, "project");
    home = join(root, "home");
    await mkdir(join(project, ".claude/skills/review"), { recursive: true });
    await mkdir(home, { recursive: true });
    await writeFile(
      join(project, ".claude/skills/review/SKILL.md"),
      "---\nname: review\ndescription: Review code\n---\n\n# Review\n",
    );
    await mkdir(join(project, ".codex"), { recursive: true });
    await writeFile(join(project, ".codex/config.toml"), 'model = "gpt-5"\n');
    originalCwd = process.cwd();
    process.chdir(project);
    vi.stubEnv("HOME", home);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["CLAUDE.md", "codex", "AGENTS.md"],
    ["AGENTS.md", "claude-code", "CLAUDE.md"],
  ])("transfers unchanged %s on first apply while preserving the source", async (source, target, destination) => {
    const clean = join(root, "Transfer Example.2026");
    await mkdir(clean);
    process.chdir(clean);
    await writeFile(source, "Keep commits small.\n");
    await captureCommand({ yes: true });
    await applyCommand("harness.yaml", { target, yes: true });
    expect(await readFile(destination, "utf8")).toContain("Keep commits small.");
    expect(await readFile(source, "utf8")).toBe("Keep commits small.\n");
    await rollbackCommand({ yes: true });
    await expect(readFile(destination, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("still blocks competing changes after the first capture", async () => {
    await writeFile("CLAUDE.md", "First.");
    await captureCommand({ yes: true });
    await writeFile("CLAUDE.md", "Changed.");
    await expect(applyCommand("harness.yaml", { target: "codex" })).rejects.toThrow("divergent-change");
  });

  it("says how to resolve a blocked apply, without printing values", async () => {
    await writeFile("CLAUDE.md", "First.");
    await captureCommand({ yes: true });
    await writeFile("CLAUDE.md", "Changed privately.");
    const message = await applyCommand("harness.yaml", { target: "codex" }).then(() => "", (error: Error) => error.message);
    const id = /--resolve (\S+)=use-desired/.exec(message)?.[1];
    expect(message).toContain("harness.yaml has one version and a tool's own file has another");
    expect(message).toContain(`--resolve ${id}=use-current\n      keep the tool's version`);
    expect(message).not.toContain("use-base");
    expect(message).not.toContain("privately");
    await applyCommand("harness.yaml", { target: "codex", resolve: [`${id}=use-desired`], yes: true });
    expect(await readFile("AGENTS.md", "utf8")).toContain("First.");
  });

  describe("literal credentials in a tool's file", () => {
    const secret = "plain-value-1";
    const server = (password: string, name = "db") =>
      JSON.stringify({ mcpServers: { [name]: { command: "npx", args: ["db"], env: { DB_PASSWORD: password } } } });
    const files = ["harness.yaml", ".gemini/settings.json", ".harness/state.json", "harness.lock"];
    const expectNoSecret = async () => {
      for (const file of files) expect(await readFile(file, "utf8"), file).not.toContain(secret);
    };
    beforeEach(async () => {
      const dir = join(root, "secrets");
      await mkdir(dir);
      process.chdir(dir);
    });

    it("applies right after a capture, and never copies the value", async () => {
      await writeFile(".mcp.json", server(secret));
      await captureCommand({ yes: true });
      await expect(applyCommand("harness.yaml", { target: "gemini" })).rejects.toThrow("Set them in your shell");
      vi.stubEnv("HARNESS_MCP_SERVERS_DB_ENV_DB_PASSWORD", "x");
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      await expectNoSecret();
      expect(await readFile(".mcp.json", "utf8")).toBe(server(secret));
      // Used to capture the literal into harness.yaml on the second run.
      expect((await applyCommand("harness.yaml", { target: "gemini", yes: true })).files).toEqual([]);
      await expectNoSecret();
    });

    it("keeps the variable name harness.yaml already uses", async () => {
      const profile = `version: "1"\nmetadata: {name: s, description: Test}\nenv: [{name: MY_PW, description: Database password}]\nmcp-servers: {db: {transport: stdio, command: npx, args: [db], env: {DB_PASSWORD: "\${MY_PW}"}}}\n`;
      await writeFile("harness.yaml", profile);
      await writeFile(".mcp.json", server(secret));
      // Unset, it would take a working password away from the tool.
      await expect(applyCommand("harness.yaml", { target: "claude-code", yes: true })).rejects.toThrow("MY_PW");
      expect(await readFile(".mcp.json", "utf8")).toBe(server(secret));
      vi.stubEnv("MY_PW", "x");
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
      expect(await readFile(".gemini/settings.json", "utf8")).toContain("${MY_PW}");
      await expectNoSecret();
    });

    it("warns when applying after a capture takes a rule out of Claude Code's settings", async () => {
      await mkdir(".claude");
      await writeFile(".claude/settings.json", JSON.stringify({ permissions: { allow: [`Bash(curl -H "X-Api-Key: ${secret}" https://a.example)`, "Bash(ls)"] } }));
      await captureCommand({ yes: true });
      const log = vi.spyOn(console, "log");
      log.mockClear();
      await applyCommand("harness.yaml", { target: "claude-code", yes: true });
      expect(log.mock.calls.join()).toContain("WARNING permissions.tools.allow.0 holds a password or key");
      expect(log.mock.calls.join()).not.toContain(secret);
      expect(JSON.parse(await readFile(".claude/settings.json", "utf8")).permissions.allow).toEqual(["Bash(ls)"]);
    });

    it("leaves native settings and files that hold a secret out of a capture", async () => {
      await mkdir(".claude/hooks", { recursive: true });
      await mkdir(".codex");
      const hook = (command: string) => [{ hooks: [{ type: "command", command }] }];
      await writeFile(".claude/settings.json", JSON.stringify({
        env: { DB_PWD: secret, PLAIN: "kept-env" },
        hooks: { Stop: hook(`curl -H 'X-Api-Key: ${secret}' https://a.example`), PreToolUse: hook("./kept-hook.sh --token $TOKEN") },
        statusLine: { type: "command", command: `status --github-token ${secret}` },
        model: "kept-model",
      }));
      await writeFile(".claude/hooks/kept.sh", "API_KEY=$1\nTOKEN=$(cat token1)\nmonkey=banana12\n");
      await writeFile(".claude/hooks/secret.sh", `curl "https://a.example/?api_key=${secret}"\n`);
      await writeFile(".codex/config.toml", `[shell_environment_policy]\nset = { DB_PWD = "${secret}" }\n`);
      await captureCommand({ yes: true });
      const captured = await readFile("harness.yaml", "utf8");
      expect(captured).not.toContain(secret);
      for (const kept of ["kept-env", "kept-hook", "kept-model", ".claude/hooks/kept.sh"]) expect(captured).toContain(kept);
      for (const left of ["settings.json:env.DB_PWD", "settings.json:hooks.Stop", "settings.json:statusLine", "path: .claude/hooks/secret.sh", "path: .codex/config.toml"]) {
        expect(captured).toContain(left);
      }
      // Applying keeps what was left out in the tool's own file.
      const before = JSON.parse(await readFile(".claude/settings.json", "utf8"));
      await applyCommand("harness.yaml", { target: "claude-code", adopt: true, yes: true });
      expect(JSON.parse(await readFile(".claude/settings.json", "utf8"))).toEqual(before);
      expect(await readFile("harness.yaml", "utf8")).toBe(captured);
    });

    it("does not read an older harness.yaml that holds the same secrets as a change", async () => {
      await mkdir(".claude");
      const hooks = (command: string) => ({ Stop: [{ hooks: [{ type: "command", command }] }] });
      const value = { hooks: hooks(`API_TOKEN=${secret} ./x.sh`), model: "m" };
      const allow = [`Bash(API_TOKEN=${secret} curl:*)`];
      await writeFile(".claude/settings.json", JSON.stringify({ permissions: { allow }, ...value }));
      const profile = JSON.stringify({
        version: "2.1", scope: "project", metadata: { name: "s", description: "Test" }, permissions: { tools: { allow } },
        vendor: { "claude-code": { settings: [{ path: ".claude/settings.json", format: "json", value, digest: digestValue(value) }] } },
      });
      await writeFile("harness.yaml", profile);
      await applyCommand("harness.yaml", { target: "claude-code", adopt: true, yes: true });
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
      expect((await applyCommand("harness.yaml", { target: "claude-code", yes: true })).files).toEqual([]);
      // A real edit still counts as one.
      await writeFile(".claude/settings.json", JSON.stringify({ permissions: { allow }, ...value, model: "other" }));
      await applyCommand("harness.yaml", { target: "claude-code", adopt: true, yes: true });
      expect(await readFile("harness.yaml", "utf8")).toContain("other");
      expect(JSON.parse(await readFile(".claude/settings.json", "utf8")).hooks).toEqual(value.hooks);
      expect(await readFile("harness.yaml", "utf8")).not.toContain(`${secret} ./x.sh`);
    });

    it("leaves a server with a key in its URL out of every other file", async () => {
      const native = (key: string) => JSON.stringify({ mcpServers: {
        db: { type: "http", url: `https://api.example.com/mcp?team=a${key}` },
        ok: { command: "npx" },
      } });
      const withKey = native(`&api_key=${secret}`);
      const log = vi.spyOn(console, "log");
      await writeFile(".mcp.json", withKey);
      await captureCommand({ yes: true });
      expect(log.mock.calls.join()).toContain("mcp-servers.db.url holds a password or key");
      const captured = await readFile("harness.yaml", "utf8");
      expect(captured).toContain("ok:");
      expect(captured).not.toContain("db:");
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      await applyCommand("harness.yaml", { target: "gemini,claude-code", yes: true });
      await expectNoSecret();
      expect(await readFile("harness.yaml", "utf8")).toBe(captured);
      // The tool keeps its own server.
      expect(await readFile(".mcp.json", "utf8")).toContain(secret);
    });

    it("refuses to copy a URL with a key over the same server in harness.yaml", async () => {
      const profile = 'version: "1"\nmetadata: {name: s, description: Test}\nmcp-servers: {db: {transport: http, url: "https://api.example.com/mcp"}}\n';
      const native = JSON.stringify({ mcpServers: { db: { type: "http", url: `https://api.example.com/mcp?api_key=${secret}` } } });
      await writeFile("harness.yaml", profile);
      await writeFile(".mcp.json", native);
      const id = "divergent-change:mcp-server:db";
      await expect(applyCommand("harness.yaml", { target: "gemini", yes: true })).rejects.toThrow(id);
      for (const choice of ["use-current", "skip"]) {
        await expect(applyCommand("harness.yaml", { target: "gemini", resolve: [`${id}=${choice}`], yes: true })).rejects.toThrow("in the URL of MCP server 'db'");
      }
      await applyCommand("harness.yaml", { target: "gemini", resolve: [`${id}=use-desired`], yes: true });
      await expect(applyCommand("harness.yaml", { target: "gemini", yes: true })).rejects.toThrow("in the URL of MCP server 'db'");
      await expectNoSecret();
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
      expect(await readFile(".mcp.json", "utf8")).toBe(native);
    });

    it("keeps secrets in permission rules and CLAUDE.md out of what apply writes", async () => {
      await mkdir(".claude");
      const settings = JSON.stringify({ permissions: { allow: ["Bash(ls:*)", `Bash(API_TOKEN=${secret} curl:*)`] } });
      const memory = `# Rules\n\nAPI_KEY=${secret}-${secret}\n`;
      await writeFile(".claude/settings.json", settings);
      await writeFile("CLAUDE.md", memory);
      await writeFile("harness.yaml", 'version: "1"\nmetadata: {name: s, description: Test}\nmcp-servers: {db: {transport: stdio, command: npx}}\n');
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      expect(log.mock.calls.join()).toContain("permissions.tools.allow.1 holds a password or key");
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      expect(await readFile("harness.yaml", "utf8")).toContain("Bash(ls:*)");
      await expectNoSecret();
      expect(await readFile("AGENTS.md", "utf8")).not.toContain(secret);
      expect(await readFile(".claude/settings.json", "utf8")).toBe(settings);
      expect(await readFile("CLAUDE.md", "utf8")).toBe(memory);
    });

    it("captures a server harness.yaml does not have by variable name", async () => {
      await writeFile("harness.yaml", 'version: "1"\nmetadata: {name: s, description: Test}\ninstructions: {operational: Hi}\n');
      await writeFile(".mcp.json", server(secret));
      vi.stubEnv("HARNESS_MCP_SERVERS_DB_ENV_DB_PASSWORD", "x");
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      await expectNoSecret();
      expect(await readFile("harness.yaml", "utf8")).toContain("name: HARNESS_MCP_SERVERS_DB_ENV_DB_PASSWORD");
    });

    it("still reports a real difference, and use-current keeps the value out", async () => {
      await writeFile(".mcp.json", server(secret));
      await captureCommand({ yes: true });
      await writeFile(".mcp.json", server(secret).replace('["db"]', '["db","--verbose"]'));
      vi.stubEnv("HARNESS_MCP_SERVERS_DB_ENV_DB_PASSWORD", "x");
      await expect(applyCommand("harness.yaml", { target: "gemini" })).rejects.toThrow("divergent-change:mcp-server:db");
      await applyCommand("harness.yaml", { target: "gemini", resolve: ["divergent-change:mcp-server:db=use-current"], yes: true });
      expect(await readFile("harness.yaml", "utf8")).toContain("--verbose");
      await expectNoSecret();
    });

    it("does not ask for a variable when harness.yaml's version is chosen", async () => {
      const profile = 'version: "1"\nmetadata: {name: s, description: Test}\nmcp-servers: {db: {transport: stdio, command: npx}}\n';
      await writeFile("harness.yaml", profile);
      await writeFile(".mcp.json", server(secret));
      await applyCommand("harness.yaml", { target: "gemini", resolve: ["divergent-change:mcp-server:db=use-desired"], yes: true });
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
      await expectNoSecret();
    });

    it("leaves a literal alone when harness.yaml holds the same one", async () => {
      const profile = `version: "1"\nmetadata: {name: s, description: Test}\nmcp-servers: {db: {transport: stdio, command: npx, args: [db], env: {DB_PASSWORD: ${secret}}}}\n`;
      await writeFile("harness.yaml", profile);
      await writeFile(".mcp.json", server(secret));
      await applyCommand("harness.yaml", { target: "gemini", yes: true });
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
    });
  });

  it("suggests copilot-vscode when the legacy copilot target is requested", () => {
    expect(() => parseTargets("copilot")).toThrow("did you mean copilot-vscode?");
  });

  it("keeps managed MCP and permission files on repeat apply for every target", async () => {
    for (const { id } of TARGETS) {
      const dir = join(root, "managed-" + id);
      await mkdir(dir);
      process.chdir(dir);
      const profile = [
        'version: "1"',
        "metadata: {name: audit, description: Repeat apply}",
        "instructions: {operational: Keep commits small.}",
        "env: [{name: PROJECT_DIR, description: Local project root}]",
        'mcp-servers: {docs: {transport: stdio, command: demo, args: ["${PROJECT_DIR}"]}}',
        "permissions: {tools: {deny: [Example]}}",
      ].join("\n");
      await writeFile("harness.yaml", profile);
      await applyCommand("harness.yaml", { target: id, yes: true });
      const second = await applyCommand("harness.yaml", { target: id, yes: true });
      expect(second.files, id).toEqual([]);
      expect(await readFile("harness.yaml", "utf8")).toBe(profile);
      const context = await buildReconciliationContext("harness.yaml", { target: id });
      const report = await checkCompiled(context.projectProfile.config, [id], new NodeFsProvider(dir));
      expect(report.hasDrift, id).toBe(false);
      expect(report.entries.some(e => e.kind === "mcp-server"), id).toBe(true);
      await rollbackCommand({ yes: true });
    }
  }, 20000);

  it.each([
    ["codex", "AGENTS.md"], ["claude-code", "CLAUDE.md"],
  ] as const)("keeps outside notes and other profiles in %s through reapply, removal and rollback", async (target, file) => {
    const dir = join(root, target);
    await mkdir(dir);
    process.chdir(dir);
    const base = 'version: "1"\nmetadata: {name: audit, description: Test}\n';
    const profile = base + "instructions: {operational: Mine}\n";
    await writeFile("harness.yaml", profile);
    await applyCommand("harness.yaml", { target, yes: true });
    const outside = "Personal note\n<!-- BEGIN harness:other:operational -->\nTheirs\n<!-- END harness:other:operational -->\n";
    const original = outside + await readFile(file, "utf8");
    await writeFile(file, original);
    await applyCommand("harness.yaml", { target, yes: true });
    expect(await readFile("harness.yaml", "utf8")).toBe(profile);
    expect(await readFile(file, "utf8")).toBe(original);
    await writeFile("harness.yaml", base);
    await applyCommand("harness.yaml", { target, yes: true });
    expect(await readFile(file, "utf8")).toBe(outside);
    await rollbackCommand({ yes: true });
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("does not import generated tool guidance when a note changes", async () => {
    const dir = join(root, "policy");
    await mkdir(dir);
    process.chdir(dir);
    const profile = 'version: "1"\nmetadata: {name: audit, description: Test}\ninstructions: {operational: Mine}\npermissions: {tools: {deny: [Read]}}\n';
    await writeFile("harness.yaml", profile);
    const flags = { target: "codex", yes: true };
    await applyCommand("harness.yaml", flags);
    const withNote = "My note\n" + await readFile("AGENTS.md", "utf8");
    await writeFile("AGENTS.md", withNote);
    await applyCommand("harness.yaml", flags);
    expect(await readFile("harness.yaml", "utf8")).toBe(profile);
    expect(await readFile("AGENTS.md", "utf8")).toBe(withNote);
  });

  it.each([
    ["mcp-servers: {docs: {transport: stdio, command: demo}}", "", ".mcp.json", '{"mcpServers":{}}'],
    ["permissions: {tools: {allow: [Read]}, paths: {writable: [notes/]}}", "permissions: {tools: {ask: [Read]}}", ".claude/settings.json", '{"permissions":{}}'],
  ])("flags retired settings until manually cleared for %s", async (initial, next, file, clean) => {
    const dir = join(root, "retire");
    await mkdir(dir);
    process.chdir(dir);
    const base = 'version: "1"\nmetadata: {name: audit, description: Test}\ninstructions: {operational: Mine}\n';
    const flags = { target: "claude-code", yes: true };
    const check = async () => checkCompiled((await buildReconciliationContext("harness.yaml", flags)).projectProfile.config,
      ["claude-code"], new NodeFsProvider(dir));
    await writeFile("harness.yaml", base + initial);
    await applyCommand("harness.yaml", flags);
    await writeFile("harness.yaml", base + next);
    expect((await check()).hasDrift).toBe(true);
    await expect(applyCommand("harness.yaml", flags)).rejects.toThrow("shared settings");
    await writeFile(file, clean);
    expect((await check()).hasDrift).toBe(false);
    await applyCommand("harness.yaml", flags);
    await applyCommand("harness.yaml", flags);
    expect(await readFile(file, "utf8")).toBe(clean);
    expect(await readFile("harness.yaml", "utf8")).toBe(base + next);
  });

  it("renames only the previously owned profile markers", async () => {
    const dir = join(root, "rename");
    await mkdir(dir);
    process.chdir(dir);
    for (const name of ["one", "two"]) {
      await writeFile("harness.yaml", `version: "1"\nmetadata: {name: ${name}, description: Test}\ninstructions: {operational: Hello}\n`);
      await applyCommand("harness.yaml", { target: "codex", yes: true });
    }
    const result = await readFile("AGENTS.md", "utf8");
    expect(result).toContain("harness:two:");
    expect(result).not.toContain("harness:one:");
  });

  it("blocks incomplete MCP removal from a shared file", async () => {
    const dir = join(root, "remove");
    await mkdir(dir);
    process.chdir(dir);
    const profile = 'version: "1"\nmetadata: {name: one, description: Test}\nmcp-servers:\n  docs: {transport: stdio, command: demo}\n';
    await writeFile("harness.yaml", profile + "  other: {transport: stdio, command: other}\n");
    await applyCommand("harness.yaml", { target: "claude-code", yes: true });
    const before = await readFile(".mcp.json", "utf8");
    await writeFile("harness.yaml", profile);
    await expect(applyCommand("harness.yaml", { target: "claude-code", yes: true })).rejects.toThrow("shared settings");
    expect(await readFile(".mcp.json", "utf8")).toBe(before);
  });

  it("recognizes and upgrades an owned legacy marker without duplicating it", async () => {
    const dir = join(root, "upgrade");
    await mkdir(dir);
    process.chdir(dir);
    await writeFile("harness.yaml", 'version: "1"\nmetadata: {name: audit, description: Upgrade}\ninstructions: {operational: Hello}\n');
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    const legacy = (await readFile("AGENTS.md", "utf8")).replaceAll("harness:audit:", "harness:resolved:");
    await writeFile("AGENTS.md", legacy);
    const state = JSON.parse(await readFile(".harness/state.json", "utf8"));
    delete state.ownership[0].markerName;
    state.ownership[0].digest = "sha256:" + computeFileHash(legacy);
    await writeFile(".harness/state.json", JSON.stringify(state));
    const { projectProfile } = await buildReconciliationContext("harness.yaml", { target: "codex" });
    expect((await checkCompiled(projectProfile.config, ["codex"], new NodeFsProvider(dir))).hasDrift).toBe(false);
    expect(await readFile("AGENTS.md", "utf8")).toEqual(legacy);
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    expect(await readFile("AGENTS.md", "utf8")).toEqual(legacy.replaceAll("harness:resolved:", "harness:audit:"));
  });

  it("exports v1 separately and previews native omissions", async () => {
    await captureCommand({ yes: true });
    const original = await readFile("harness.yaml", "utf8");
    await captureCommand({ portable: true, json: true });
    const preview = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
    expect(preview.omitted).toContain("vendor.codex");
    await expect(readFile("harness.portable.yaml")).rejects.toMatchObject({ code: "ENOENT" });
    await captureCommand({ portable: true, yes: true });
    const portable = await readFile("harness.portable.yaml", "utf8");
    expect(portable).toContain('version: "1"');
    expect(portable).toContain("schema/v1/harness.schema.json");
    expect(portable).not.toMatch(/^(scope|vendor):/m);
    expect(await readFile("harness.yaml", "utf8")).toBe(original);
    await expect(captureCommand({ portable: true, output: "harness.yaml", yes: true, force: true })).rejects.toThrow("separate");
  });

  it("captures, applies, and restores a whole transaction", async () => {
    await captureCommand({ scope: "project", yes: true });
    expect(await readFile(join(project, "harness.yaml"), "utf8")).toContain('version: "2.1"');

    await unlink(join(project, ".codex/config.toml"));
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    expect(await readFile(join(project, ".agents/skills/review/SKILL.md"), "utf8")).toContain("# Review");
    expect(await readFile(join(project, ".codex/config.toml"), "utf8")).toContain('model = "gpt-5"');
    expect(await readFile(join(project, ".harness/state.json"), "utf8")).toContain("lastKnownGood");

    await rollbackCommand({ yes: true });
    await expect(readFile(join(project, ".agents/skills/review/SKILL.md"), "utf8")).rejects.toThrow();
  });

  it("previews capture by default and preserves source-only project intent", async () => {
    const original = [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: existing",
      "  description: Existing portable intent",
      "plugins:",
      "  - name: review",
      "    source: acme/review",
      "policy:",
      "  require-integrity: true",
      "",
    ].join("\n");
    await writeFile(join(project, "harness.yaml"), original);

    await captureCommand({ portable: true, yes: true });
    const exported = await readFile("harness.portable.yaml", "utf8");
    expect(exported).toContain("source: acme/review");
    expect(exported).toContain("require-integrity: true");
    expect(exported).toContain("name: existing");
    expect(exported).not.toContain(".claude/skills");
    await captureCommand({ scope: "project" });
    expect(await readFile(join(project, "harness.yaml"), "utf8")).toBe(original);
    await captureCommand({ scope: "project", yes: true, force: true });
    const captured = await readFile(join(project, "harness.yaml"), "utf8");
    expect(captured).toContain("source: acme/review");
    expect(captured).toContain("require-integrity: true");
    expect(captured).toContain("codex:");
  });

  it("persists use-current conflict resolution into the project profile", async () => {
    const profilePath = join(project, "harness.yaml");
    await writeFile(profilePath, [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: conflict",
      "  description: Conflict fixture",
      "instructions:",
      "  operational: Base instruction.",
      "",
    ].join("\n"));
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    const nativePath = join(project, "AGENTS.md");
    await writeFile(nativePath, (await readFile(nativePath, "utf8")).replace("Base instruction.", "Current instruction."));
    await writeFile(profilePath, (await readFile(profilePath, "utf8")).replace("Base instruction.", "Desired instruction."));
    const conflict = (await buildReconciliationContext("harness.yaml", { target: "codex" })).plan.conflicts[0];
    expect(conflict).toBeTruthy();

    await applyCommand("harness.yaml", {
      target: "codex",
      yes: true,
      resolve: [`${conflict.id}=use-current`],
    });
    expect(await readFile(profilePath, "utf8")).toContain("Current instruction.");
    expect((await buildReconciliationContext("harness.yaml", { target: "codex" })).plan.conflicts).toEqual([]);
  });

  it("promotes a validated capsule into the personal content-addressed catalog", async () => {
    const source = join(root, "shared-review");
    await mkdir(join(source, "scripts"), { recursive: true });
    await writeFile(
      join(source, "SKILL.md"),
      "---\nname: shared-review\ndescription: Shared review\n---\n\n# Shared\n",
    );
    await writeFile(join(source, "scripts/check.sh"), "#!/bin/sh\necho ok\n");

    await skillsPromoteCommand(source, { mode: "capsule", scope: "personal", yes: true });
    const profile = await readFile(join(home, ".harness/harness.yaml"), "utf8");
    expect(profile).toContain("capsule:personal/shared-review");
    expect(profile).toMatch(/sha256:\s*[a-f0-9]{64}/);
    expect(await readFile(join(home, ".codex/skills/shared-review/SKILL.md"), "utf8")).toContain("# Shared");
    expect(await readFile(join(home, ".cursor/skills/shared-review/scripts/check.sh"), "utf8")).toContain("echo ok");
  });

  it("treats intact managed-only instructions as the current reconciliation peer", async () => {
    const managedProject = join(root, "managed-project");
    await mkdir(managedProject, { recursive: true });
    process.chdir(managedProject);
    await writeFile(join(managedProject, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: managed",
      "  description: Managed instructions",
      "instructions:",
      "  operational: Use the managed review workflow.",
      "",
    ].join("\n"));
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    const context = await buildReconciliationContext("harness.yaml", { target: "codex" });
    expect(context.plan.conflicts).toEqual([]);
    expect(context.plan.operations.find((operation) => operation.identity.kind === "instructions")?.direction).toBe("noop");
  });

  it("round-trips normalized skills and instructions across every compile target", async () => {
    for (const target of TARGETS) {
      const targetProject = join(root, `round-trip-${target.id}`);
      await mkdir(join(targetProject, "skill-source"), { recursive: true });
      await writeFile(
        join(targetProject, "skill-source/SKILL.md"),
        "---\nname: portable-review\ndescription: Portable review\n---\n\n# Portable review\n",
      );
      await writeFile(join(targetProject, "harness.yaml"), [
        '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
        'version: "2"',
        "kind: profile",
        "scope: project",
        "metadata:",
        `  name: round-trip-${target.id}`,
        "  description: Cross-target round trip",
        "skills:",
        "  - name: portable-review",
        "    source: ./skill-source",
        "instructions:",
        "  operational: Use the portable review workflow.",
        "",
      ].join("\n"));
      process.chdir(targetProject);
      await applyCommand("harness.yaml", { target: target.id, yes: true });
      const skillDir = target.id === "claude-code" ? ".claude/skills" : target.skillsDir!;
      expect(await readFile(join(targetProject, skillDir, "portable-review/SKILL.md"), "utf8")).toContain("# Portable review");
      const context = await buildReconciliationContext("harness.yaml", { target: target.id });
      expect(context.plan.conflicts, target.id).toEqual([]);
      const checked = await checkCompiled(context.projectProfile.config, [target.id], new NodeFsProvider(targetProject));
      expect(checked.entries.filter(entry => entry.status !== "ok"), target.id).toEqual([]);
      expect(checked.entries.some(entry => entry.kind === "instruction")).toBe(true);
      const portableOperations = context.plan.operations
        .filter((operation) => ["skill", "instructions"].includes(operation.identity.kind));
      expect(
        portableOperations.every((operation) => operation.direction === "noop"),
        `${target.id}: ${portableOperations.map((operation) => `${operation.identity.kind}=${operation.direction}`).join(", ")}`,
      ).toBe(true);
    }
  }, 30_000);

  it("detects an extra file added to a managed skill as peer divergence", async () => {
    const targetProject = join(root, "skill-divergence");
    await mkdir(join(targetProject, "skill-source"), { recursive: true });
    await writeFile(join(targetProject, "skill-source/SKILL.md"), "---\nname: review\ndescription: Review\n---\n\n# Review\n");
    await writeFile(join(targetProject, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: divergence",
      "  description: Divergence fixture",
      "skills:",
      "  - name: review",
      "    source: ./skill-source",
      "",
    ].join("\n"));
    process.chdir(targetProject);
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    await writeFile(join(targetProject, ".agents/skills/review/LOCAL.md"), "local-only\n");
    const context = await buildReconciliationContext("harness.yaml", { target: "codex" });
    expect(context.plan.operations.find((operation) => operation.identity.kind === "skill")?.direction).toBe("capture-current");
  });

  it("blocks deployment when local skill bytes do not match the integrity pin", async () => {
    const targetProject = join(root, "integrity-mismatch");
    await mkdir(join(targetProject, "skill-source"), { recursive: true });
    await writeFile(join(targetProject, "skill-source/SKILL.md"), "---\nname: review\ndescription: Review\n---\n\n# Tampered\n");
    await writeFile(join(targetProject, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: integrity-mismatch",
      "  description: Integrity mismatch fixture",
      "skills:",
      "  - name: review",
      "    source: ./skill-source",
      `    integrity: { sha256: ${"a".repeat(64)} }`,
      "",
    ].join("\n"));
    process.chdir(targetProject);
    await expect(applyCommand("harness.yaml", { target: "codex", yes: true })).rejects.toThrow("integrity mismatch");
    await expect(readFile(join(targetProject, ".agents/skills/review/SKILL.md"), "utf8")).rejects.toThrow();
  });

  it("retains managed files and ownership for targets outside a scoped apply", async () => {
    const targetProject = join(root, "target-scoped");
    await mkdir(join(targetProject, "skill-source"), { recursive: true });
    await writeFile(join(targetProject, "skill-source/SKILL.md"), "---\nname: review\ndescription: Review\n---\n\n# Review\n");
    await writeFile(join(targetProject, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: target-scoped",
      "  description: Target scoped fixture",
      "skills:",
      "  - name: review",
      "    source: ./skill-source",
      "",
    ].join("\n"));
    process.chdir(targetProject);
    await applyCommand("harness.yaml", { target: "codex", yes: true });
    await applyCommand("harness.yaml", { target: "grok-build", yes: true });

    expect(await readFile(join(targetProject, ".agents/skills/review/SKILL.md"), "utf8")).toContain("# Review");
    expect(await readFile(join(targetProject, ".cursor/skills/review/SKILL.md"), "utf8")).toContain("# Review");
    const state = JSON.parse(await readFile(join(targetProject, ".harness/state.json"), "utf8")) as {
      ownership: Array<{ target: string }>;
    };
    expect(new Set(state.ownership.map((entry) => entry.target))).toEqual(new Set(["codex", "grok-build"]));
  });

  it("applies an assigned organization profile and reports rollout health", async () => {
    await writeFile(join(project, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: rollout-project",
      "  description: Rollout project",
      "",
    ].join("\n"));
    const profile: HarnessConfig = {
      version: "2",
      kind: "profile",
      scope: "organization",
      metadata: { name: "engineering", description: "Engineering policy" },
      instructions: { operational: "Use the organization review workflow." },
    };
    const digest = digestValue(profile);
    const rollout = {
      id: "rollout-1",
      artifactId: `org-1:${digest}`,
      releaseDigest: digest,
      status: "active",
      effectiveAt: "2020-01-01T00:00:00.000Z",
      rings: [{ name: "all", percentage: 100 }],
      deviceReports: [],
    };
    const requests: Array<{ path: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      requests.push({ path: url.pathname, body: init?.body as string | undefined });
      const body = url.pathname.endsWith("/policy")
        ? { automaticUpdates: true }
        : url.pathname.endsWith("/rollouts")
          ? [rollout]
          : url.pathname.endsWith("/blob")
            ? { profile }
            : rollout;
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    await syncOrganizationRollout("org-1", { project: "harness.yaml", target: "codex", json: true });

    expect(await readFile(join(project, "AGENTS.md"), "utf8")).toContain("organization review workflow");
    expect(await readFile(join(project, ".harness/device.json"), "utf8")).toContain(digest);
    expect(await readFile(join(project, ".harness/.gitignore"), "utf8")).toBe("*\n");
    expect(requests.some((request) => request.path.endsWith("/rollouts/rollout-1/report") && request.body?.includes('"healthy"'))).toBe(true);
  });

  it("persists a stable rollout installation identity before ring eligibility", async () => {
    await writeFile(join(project, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: rollout-project",
      "  description: Rollout project",
      "",
    ].join("\n"));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      return Response.json(url.pathname.endsWith("/policy") ? { automaticUpdates: false } : []);
    }));

    await syncOrganizationRollout("org-1", { project: "harness.yaml", json: true });
    const first = JSON.parse(await readFile(join(project, ".harness/device.json"), "utf8")) as { installationId: string };
    await syncOrganizationRollout("org-1", { project: "harness.yaml", json: true });
    const second = JSON.parse(await readFile(join(project, ".harness/device.json"), "utf8")) as { installationId: string };
    expect(second.installationId).toBe(first.installationId);
  });

  it("reports a failed rollout when artifact preflight rejects its profile", async () => {
    await writeFile(join(project, "harness.yaml"), [
      '$schema: "https://harnessprotocol.io/schema/v2/harness.schema.json"',
      'version: "2"',
      "kind: profile",
      "scope: project",
      "metadata:",
      "  name: rollout-project",
      "  description: Rollout project",
      "",
    ].join("\n"));
    const profile: HarnessConfig = {
      version: "2",
      kind: "profile",
      scope: "organization",
      metadata: { name: "unsafe-local", description: "Local organization source" },
      skills: [{ name: "local", source: "./skills/local", integrity: { sha256: "a".repeat(64) } }],
    };
    const digest = digestValue(profile);
    const rollout = {
      id: "rollout-preflight",
      artifactId: `org-1:${digest}`,
      releaseDigest: digest,
      status: "active",
      effectiveAt: "2020-01-01T00:00:00.000Z",
      rings: [{ name: "all", percentage: 100 }],
      deviceReports: [],
    };
    const requests: Array<{ path: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      requests.push({ path: url.pathname, body: init?.body as string | undefined });
      const body = url.pathname.endsWith("/policy")
        ? { automaticUpdates: true }
        : url.pathname.endsWith("/rollouts")
          ? [rollout]
          : url.pathname.endsWith("/blob")
            ? { profile }
            : rollout;
      return Response.json(body);
    }));

    await expect(syncOrganizationRollout("org-1", { project: "harness.yaml", target: "codex", json: true }))
      .rejects.toThrow("must use an immutable registry or repository source");
    expect(requests.some((request) => request.path.endsWith("/rollouts/rollout-preflight/report") && request.body?.includes('"failed"'))).toBe(true);
  });
});

describe("retainManagedSourceOnlyResources legacy skill pins", () => {
  it("replaces the current skill with the base when its pin is a legacy localeCompare digest", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { computeFileHash, legacySkillDirectoryDigest, skillDirectoryDigest } = await import("@harness-kit/core");
    const { retainManagedSourceOnlyResources } = await import("../src/commands/portability-common.js");
    const root = await mkdtemp(join(tmpdir(), "harness-legacy-pin-"));
    const dir = join(root, ".claude/skills/review");
    await mkdir(dir, { recursive: true });
    const contents = { "a.md": "a", "README.md": "r", "SKILL.md": "s" };
    const entries = Object.entries(contents).map(([path, content]) => ({ path, digest: computeFileHash(content) }));
    const legacy = legacySkillDirectoryDigest(entries);
    expect(legacy).not.toBe(skillDirectoryDigest(entries));
    for (const [path, content] of Object.entries(contents)) await writeFile(join(dir, path), content);
    const resource = (pin: string) => ({
      identity: { kind: "skill" },
      alias: "review",
      scope: "project",
      value: { integrity: { sha256: pin } },
    }) as never;
    const state = {
      version: 1,
      lastApplied: [resource("base")],
      ownership: entries.map((entry) => ({
        path: `.claude/skills/review/${entry.path}`,
        target: "claude-code",
        slot: "skills",
        digest: `sha256:${entry.digest}`,
        managed: true,
      })),
    } as never;
    const current = resource(legacy);
    const result = await retainManagedSourceOnlyResources(root, [current], state, ["claude-code"]);
    expect(result[0]).not.toBe(current);
    const stale = resource("0".repeat(64));
    const kept = await retainManagedSourceOnlyResources(root, [stale], state, ["claude-code"]);
    expect(kept[0]).toBe(stale);
  });
});
