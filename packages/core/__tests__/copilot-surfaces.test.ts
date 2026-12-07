import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { observeSurface } from "../src/observe/observe-surface.js";
import type { ObserveOptions } from "../src/observe/observe-surface.js";
import { fromBundle, toBundle } from "../src/definitions/bundle.js";
import { getSurface } from "../src/surfaces/registry.js";
import { homeWriteScope, isWritableHomePath, projectWriteScope } from "../src/surfaces/write-scope.js";
import { planStoreWrite, resolveWriteStore } from "../src/write/write-store.js";
import { loadFixtureProject } from "./helpers/load-fixture-tree.js";
import { MockFsProvider } from "./helpers/mock-fs.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures", "copilot");
const HOME = "/home/user";
const PROJECT = "/project";
const OPTS: ObserveOptions = { projectRoot: PROJECT, homeRoot: HOME, platform: "darwin" };
const SETTINGS = `${HOME}/Library/Application Support/Code/User/settings.json`;

/** Fixture files carry a leading `//` header naming the vendor doc; strip it for strict-JSON stores. */
function fixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8")
    .split("\n")
    .filter((line) => !line.startsWith("//"))
    .join("\n");
}

/** The fixture as shipped, header and inline comments included (VS Code's mcp.json is JSONC). */
function rawFixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8");
}

const SERVER = { transport: "stdio" as const, command: "pg-mcp", args: ["--local"] };

describe("resolveWriteStore: copilot-vscode project MCP target (C4)", () => {
  const vscode = getSurface("copilot-vscode");

  it("writes .vscode/mcp.json when the experimental setting is absent", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const store = await resolveWriteStore(vscode, "mcp-server", "project", fs, HOME);
    expect(store?.path).toBe(".vscode/mcp.json");
  });

  it("writes .mcp.json when chat.mcp.workspaceRootConfig.enabled is true", async () => {
    const fs = new MockFsProvider(
      {
        // JSONC: a comment and a trailing comma, as VS Code allows.
        [SETTINGS]: `{\n  // opt in\n  "chat.mcp.workspaceRootConfig.enabled": true,\n}\n`,
      },
      PROJECT,
      HOME,
    );
    const store = await resolveWriteStore(vscode, "mcp-server", "project", fs, HOME);
    expect(store?.path).toBe(".mcp.json");
  });

  it("falls back to .vscode/mcp.json when the setting is false, or the settings file is unreadable", async () => {
    const off = new MockFsProvider({ [SETTINGS]: `{"chat.mcp.workspaceRootConfig.enabled": false}` }, PROJECT, HOME);
    expect((await resolveWriteStore(vscode, "mcp-server", "project", off, HOME))?.path).toBe(".vscode/mcp.json");
    const broken = new MockFsProvider({ [SETTINGS]: `{ not json` }, PROJECT, HOME);
    expect((await resolveWriteStore(vscode, "mcp-server", "project", broken, HOME))?.path).toBe(".vscode/mcp.json");
  });

  it("follows the platform's settings path", async () => {
    const fs = new MockFsProvider(
      { [`${HOME}/.config/Code/User/settings.json`]: `{"chat.mcp.workspaceRootConfig.enabled": true}` },
      PROJECT,
      HOME,
    );
    expect((await resolveWriteStore(vscode, "mcp-server", "project", fs, HOME, "linux"))?.path).toBe(".mcp.json");
    expect((await resolveWriteStore(vscode, "mcp-server", "project", fs, HOME, "darwin"))?.path).toBe(".vscode/mcp.json");
  });

  it("returns null when the surface has no store of that kind and scope", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    expect(await resolveWriteStore(vscode, "plugin", "user", fs, HOME)).toBeNull();
  });
});

describe("copilot-vscode user scope (C11)", () => {
  const vscode = getSurface("copilot-vscode");

  it("user-scope copilot-vscode write targets profile mcp.json, never ~/.copilot/mcp-config.json", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const store = await resolveWriteStore(vscode, "mcp-server", "user", fs, HOME);
    expect(store?.path).toBe("Library/Application Support/Code/User/mcp.json");
    expect(store?.shape?.rootKey).toBe("servers");
  });

  it("declares ~/.copilot/mcp-config.json as read-only on this surface, and a write to it is refused", async () => {
    const shared = vscode.stores.find((s) => s.scope === "user" && s.path === ".copilot/mcp-config.json");
    expect(shared?.writable).toBe(false);
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const plan = await planStoreWrite(fs, shared!, `${HOME}/.copilot/mcp-config.json`, {
      kind: "mcp-server",
      name: "pg",
      value: SERVER,
    });
    expect(plan.supported).toBe(false);
  });

  it("copilot-cli stays the write target for ~/.copilot/mcp-config.json", async () => {
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const store = await resolveWriteStore(getSurface("copilot-cli"), "mcp-server", "user", fs, HOME);
    expect(store?.path).toBe(".copilot/mcp-config.json");
  });

  it("does not list the shared file as a writable store of copilot-vscode in the write scope", () => {
    const scope = homeWriteScope("darwin", [{ ...vscode, stores: vscode.stores }]);
    expect(isWritableHomePath(".copilot/mcp-config.json", scope)).toBe(false);
    expect(isWritableHomePath("Library/Application Support/Code/User/mcp.json", scope)).toBe(true);
    // The settings file is read for writeWhen, never written.
    expect(isWritableHomePath("Library/Application Support/Code/User/settings.json", scope)).toBe(false);
  });
});

describe("copilot MCP files: reads and writes", () => {
  it("reads both portable and deprecated files", async () => {
    const fs = new MockFsProvider(
      {
        [`${PROJECT}/.mcp.json`]: fixture("portable-mcp.jsonc"),
        [`${PROJECT}/.vscode/mcp.json`]: rawFixture("vscode-mcp.jsonc"),
      },
      PROJECT,
      HOME,
    );
    const obs = await observeSurface(fs, getSurface("copilot-vscode"), OPTS);
    const mcp = obs.resources.filter((r) => r.kind === "mcp-server");
    expect(mcp.map((r) => r.name).sort()).toEqual(["docs", "github", "memory", "perplexity"]);
    expect(obs.skipped).toEqual([]);
    const byName = Object.fromEntries(mcp.map((r) => [r.name, r]));
    expect(byName.memory?.provenance.file).toBe(`${PROJECT}/.mcp.json`);
    expect(byName.github?.provenance.file).toBe(`${PROJECT}/.vscode/mcp.json`);
    // `${env:NAME}` in the deprecated file reads as the portable plain form.
    expect(byName.perplexity?.value).toMatchObject({ env: { PERPLEXITY_API_KEY: "${PERPLEXITY_API_KEY}" } });
    expect(byName.docs?.value).toMatchObject({ transport: "sse", headers: { "X-Team": "${TEAM_ID:-platform}" } });
  });

  it("marks the deprecated stores and trust-gates the Copilot CLI project files", () => {
    const vscodeStores = getSurface("copilot-vscode").stores.filter((s) => s.kind === "mcp-server");
    const deprecated = vscodeStores.filter((s) => s.deprecatedAfter !== undefined).map((s) => s.path);
    expect(deprecated.sort()).toEqual([".vscode/mcp.json", "Library/Application Support/Code/User/mcp.json"].sort());
    for (const s of vscodeStores.filter((s) => s.deprecatedAfter)) expect(s.deprecatedAfter).toBe("2027-02");

    const cliProject = getSurface("copilot-cli").stores.filter((s) => s.kind === "mcp-server" && s.scope === "project");
    expect(cliProject.map((s) => s.path)).toEqual([".mcp.json", ".github/mcp.json"]);
    for (const s of cliProject) expect(s.trustGated).toBe(true);
  });

  it("writes the portable shape to .mcp.json and the deprecated shape to .vscode/mcp.json", async () => {
    const vscode = getSurface("copilot-vscode");
    const fs = new MockFsProvider({}, PROJECT, HOME);
    const env = { transport: "stdio" as const, command: "x", env: { KEY: "${KEY}" } };

    const portable = vscode.stores.find((s) => s.path === ".mcp.json")!;
    const p = await planStoreWrite(fs, portable, `${PROJECT}/.mcp.json`, { kind: "mcp-server", name: "x", value: env });
    if (!p.supported) throw new Error(p.reason);
    expect(JSON.parse(p.changes[0]!.after!)).toEqual({
      mcpServers: { x: { type: "stdio", command: "x", env: { KEY: "${KEY}" } } },
    });

    const legacy = vscode.stores.find((s) => s.path === ".vscode/mcp.json")!;
    const l = await planStoreWrite(fs, legacy, `${PROJECT}/.vscode/mcp.json`, { kind: "mcp-server", name: "x", value: env });
    if (!l.supported) throw new Error(l.reason);
    expect(JSON.parse(l.changes[0]!.after!)).toEqual({
      servers: { x: { type: "stdio", command: "x", env: { KEY: "${env:KEY}" } } },
    });
  });

  it("copilot-cli reads local and stdio entries and writes type local", async () => {
    const fs = new MockFsProvider({ [`${HOME}/.copilot/mcp-config.json`]: fixture("cli-mcp-config.jsonc") }, PROJECT, HOME);
    const cli = getSurface("copilot-cli");
    const obs = await observeSurface(fs, cli, OPTS);
    const mcp = Object.fromEntries(obs.resources.filter((r) => r.kind === "mcp-server").map((r) => [r.name, r.value]));
    expect(mcp.playwright).toEqual({ transport: "stdio", command: "npx", args: ["@playwright/mcp@latest"] });
    expect(mcp["legacy-stdio"]).toMatchObject({ transport: "stdio", command: "node" });
    expect(mcp.context7).toEqual({ transport: "http", url: "https://mcp.context7.com/mcp" });

    const store = await resolveWriteStore(cli, "mcp-server", "user", fs, HOME);
    const plan = await planStoreWrite(fs, store!, `${HOME}/.copilot/mcp-config.json`, {
      kind: "mcp-server",
      name: "pg",
      value: SERVER,
    });
    if (!plan.supported) throw new Error(plan.reason);
    expect(JSON.parse(plan.changes[0]!.after!).mcpServers.pg).toEqual({ type: "local", command: "pg-mcp", args: ["--local"] });
  });
});

describe("copilot stores for skills, instructions and plugins", () => {
  it("declares the Copilot CLI skill directories", () => {
    const skills = getSurface("copilot-cli").stores.filter((s) => s.kind === "skill");
    expect(skills.map((s) => `${s.scope}:${s.path}`).sort()).toEqual([
      "project:.agents/skills",
      "project:.claude/skills",
      "project:.github/skills",
      "user:.agents/skills",
      "user:.copilot/skills",
    ]);
  });

  it("reads .github/instructions as a directory store that harness-kit does not write", async () => {
    const store = getSurface("copilot-vscode").stores.find((s) => s.path === ".github/instructions");
    expect(store).toMatchObject({ kind: "instructions", scope: "project", formatId: "markdown-instructions", shape: { directory: true } });
    // The directory executor writes `<name>.md`; a read entry is already named
    // `<x>.instructions.md`, so a write would produce `<x>.instructions.md.md`.
    expect(store?.writable).toBe(false);
    expect(projectWriteScope().directories).not.toContain(".github/instructions");

    const fs = new MockFsProvider({ [`${PROJECT}/.github/instructions/ts.instructions.md`]: "---\napplyTo: '**/*.ts'\n---\nUse strict mode.\n" }, PROJECT, HOME);
    const obs = await observeSurface(fs, getSurface("copilot-vscode"), OPTS);
    expect(obs.resources.filter((r) => r.provenance.file.includes(".github/instructions")).map((r) => r.name)).toEqual(["ts.instructions.md"]);
  });

  it("lists installed copilot plugins as name@marketplace", async () => {
    const fs = loadFixtureProject(resolve(FIXTURES, "installed-plugins"), `${HOME}/.copilot/installed-plugins`, HOME);
    const obs = await observeSurface(fs, getSurface("copilot-cli"), OPTS);
    const plugins = obs.resources.filter((r) => r.kind === "plugin");
    // `_direct` entries are plugins with no marketplace: the bare plugin name.
    expect(plugins.map((r) => r.name).sort()).toEqual(["lint-kit@acme-tools", "review-kit@acme-tools", "solo-plugin"]);
    expect(plugins.every((r) => r.scope === "user")).toBe(true);
    expect(plugins.find((r) => r.name === "lint-kit@acme-tools")?.value).toMatchObject({ name: "lint-kit", marketplace: "acme-tools", enabled: true });
    expect(plugins.find((r) => r.name === "solo-plugin")?.value).toMatchObject({ name: "solo-plugin", marketplace: "" });
  });

  it("never writes the plugin store", () => {
    const scope = homeWriteScope("darwin");
    expect(isWritableHomePath(".copilot/installed-plugins/m/p/plugin.json", scope)).toBe(false);
  });
});

describe("copilot descriptors in a definitions bundle", () => {
  it("round-trip through the bundle, writeWhen platform paths and plugin store included", () => {
    const surfaces = [getSurface("copilot-vscode"), getSurface("copilot-cli")];
    const bundle = toBundle({ surfaces, capabilityMatrix: [], bundleNumber: 1 });
    expect(fromBundle(JSON.parse(JSON.stringify(bundle))).surfaces).toEqual(surfaces);
  });
});

describe("copilot-cli project MCP writes (fix round 1)", () => {
  const cli = getSurface("copilot-cli");
  const SHARED = `${PROJECT}/.mcp.json`;
  const SHARED_TEXT = `{\n  // shared with Claude Code and VS Code\n  "mcpServers": { "keep": { "type": "stdio", "command": "k" } },\n}\n`;

  it("project-scope MCP write targets .github/mcp.json only and leaves .mcp.json untouched", async () => {
    const fs = new MockFsProvider({ [SHARED]: SHARED_TEXT }, PROJECT, HOME);
    const store = await resolveWriteStore(cli, "mcp-server", "project", fs, HOME);
    expect(store?.path).toBe(".github/mcp.json");
    const plan = await planStoreWrite(fs, store!, `${PROJECT}/.github/mcp.json`, { kind: "mcp-server", name: "pg", value: SERVER });
    if (!plan.supported) throw new Error(plan.reason);
    expect(plan.changes.map((c) => c.path)).toEqual([`${PROJECT}/.github/mcp.json`]);
    expect(fs.getFile(SHARED)).toBe(SHARED_TEXT);
  });

  it("keeps .mcp.json readable but read-only on copilot-cli, and refuses a write to it", async () => {
    const shared = cli.stores.find((s) => s.scope === "project" && s.path === ".mcp.json")!;
    expect(shared.writable).toBe(false);
    const fs = new MockFsProvider({ [SHARED]: SHARED_TEXT }, PROJECT, HOME);
    const plan = await planStoreWrite(fs, shared, SHARED, { kind: "mcp-server", name: "pg", value: SERVER });
    expect(plan.supported).toBe(false);
  });

  it("reads a commented .mcp.json on copilot-cli, as on copilot-vscode", async () => {
    const fs = new MockFsProvider({ [SHARED]: SHARED_TEXT }, PROJECT, HOME);
    for (const id of ["copilot-cli", "copilot-vscode"] as const) {
      const obs = await observeSurface(fs, getSurface(id), OPTS);
      expect(obs.skipped, id).toEqual([]);
      expect(obs.resources.filter((r) => r.kind === "mcp-server").map((r) => r.name), id).toEqual(["keep"]);
    }
  });
});
